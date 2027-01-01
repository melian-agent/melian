import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { Owner } from "@melian-agent/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolProcess, ToolResult } from "../src/container-command.ts";
import {
	ContainerSlots,
	configRefusal,
	DockerAdapter,
	type DockerAdapterOptions,
	type DockerRefusal,
	dockerSettings,
	giveAway,
} from "../src/docker-workspace.ts";
import { Workspace, WorkspaceError } from "../src/workspace.ts";
import { toolText } from "../src/workspace-files.ts";

// The adapter against a fake client. The fake process has no kill method, as ToolProcess has none: the adapter ends a
// command only by asking the daemon to kill its container by name.

const image = `example.invalid/image@sha256:${"a".repeat(64)}`;
const recipe = { image, prepare: [] };
const request = { directory: "/scratch/copy-1", command: "npm test", image, reach: "none" as const };
const gib = 1024 ** 3;

class FakeProcess extends EventEmitter implements ToolProcess {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();

	say(text: string): void {
		this.stdout.write(text);
	}

	close(code: number | null): void {
		this.stdout.end();
		this.stderr.end();
		setImmediate(() => this.emit("close", code, null));
	}
}

const ok: ToolResult = { code: 0, stdout: "", stderr: "" };

function versionJson(components: unknown = [{ Name: "Engine", Version: "29.9.3" }]): string {
	return JSON.stringify({
		Client: { Version: "29.9.3" },
		Server: { Version: "29.9.3", Os: "linux", Arch: "amd64", Components: components },
	});
}

function infoJson(more: Record<string, unknown> = {}): string {
	return JSON.stringify({
		MemTotal: 16 * gib,
		NCPU: 8,
		MemoryLimit: true,
		SwapLimit: true,
		PidsLimit: true,
		SecurityOptions: ["name=seccomp,profile=builtin", "name=cgroupns"],
		Runtimes: { runc: { path: "runc" }, runsc: { path: "/usr/bin/runsc" } },
		...more,
	});
}

class FakeDocker {
	readonly calls: (readonly string[])[] = [];
	readonly runs: { args: readonly string[]; process: FakeProcess }[] = [];
	readonly answers = new Map<string, ToolResult>();
	readonly configs = new Map<string, unknown>([
		[image, { Cmd: ["sh"], Env: ["PATH=/bin"] }],
		[dockerSettings.checkImage, { Cmd: ["sh"], Env: ["PATH=/bin"] }],
	]);
	// What the kernel check's container prints and how it exits, or `hang` for one that never ends.
	check: { output: string; code: number } | "hang" = { output: "4.19.0-gvisor\nno-keys\n", code: 0 };
	killExits = true;
	readonly walked: string[] = [];

	options(more: Partial<DockerAdapterOptions> = {}): DockerAdapterOptions {
		let names = 0;
		return {
			platform: "linux",
			paths: [process.execPath],
			uid: 1000,
			gid: 1001,
			owner: "test-owner",
			grace: 20,
			slots: new ContainerSlots(4),
			name: () => `melian-ws-test${names++}`,
			walk: async (path) => {
				this.walked.push(path);
			},
			call: async (tool, args) => {
				this.calls.push(tool === "/usr/bin/runsc" ? [tool, ...args] : args);
				const answer = this.answers.get(args.join(" "));
				if (answer !== undefined) return answer;
				if (tool === "/usr/bin/runsc") return { code: 0, stdout: "runsc version release-20261214.0\n", stderr: "" };
				if (args[0] === "version") return { code: 0, stdout: versionJson(), stderr: "" };
				if (args[0] === "info") return { code: 0, stdout: infoJson(), stderr: "" };
				if (args[0] === "image") {
					const config = this.configs.get(args.at(-1)!);
					return config === undefined
						? { code: 1, stdout: "", stderr: "Error response from daemon: No such image" }
						: { code: 0, stdout: `${JSON.stringify(config)}\n`, stderr: "" };
				}
				if (args[0] === "kill" && this.killExits)
					for (const run of this.runs) if (run.args.includes(args[1]!)) run.process.close(137);
				return ok;
			},
			spawn: (_, args) => {
				const process = new FakeProcess();
				this.runs.push({ args, process });
				if (args.includes(dockerSettings.checkImage) && this.check !== "hang") {
					const { output, code } = this.check;
					setImmediate(() => {
						process.say(`${args.at(-2)}\n${output}`);
						process.close(code);
					});
				}
				return process;
			},
			...more,
		};
	}

	commands(): { args: readonly string[]; process: FakeProcess }[] {
		return this.runs.filter((run) => !run.args.includes(dockerSettings.checkImage));
	}

	checks(): number {
		return this.runs.length - this.commands().length;
	}
}

// The host directory a container's arguments mount.
function mounted(args: readonly string[]): string {
	const mount = args.find((arg) => arg.startsWith("type=bind,source="))!;
	return mount.slice("type=bind,source=".length, mount.indexOf(",target="));
}

async function settled(): Promise<void> {
	for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

// The kernel check makes a real directory, so the command's container starts after file system calls, not a tick.
async function until(ready: () => boolean): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (!ready()) {
		if (Date.now() > deadline) throw new Error("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 2));
	}
	await settled();
}

// Vitest's `rejects.toThrow(message)` passes for a promise that rejects with `undefined`, so this asserts the error.
async function refusedWith(promise: Promise<unknown>, message: string): Promise<void> {
	const failure = await promise.then(
		() => undefined,
		(error: unknown) => error,
	);
	expect(failure).toBeInstanceOf(WorkspaceError);
	expect((failure as Error).message).toBe(message);
}

// Starts `command` and answers it as a container that printed its marker and `output`, then exited `code`.
async function runOnce(adapter: DockerAdapter, docker: FakeDocker, output = "done\n", code = 0, command = request) {
	const chunks: Buffer[] = [];
	const before = docker.commands().length;
	const started = adapter.start(command, (chunk) => chunks.push(chunk));
	await until(() => docker.commands().length > before);
	const run = docker.commands().at(-1)!;
	run.process.say(`${run.args.at(-2)}\n${output}`);
	run.process.close(code);
	const exit = await started.wait();
	await started.end();
	return { exit, output: Buffer.concat(chunks).toString() };
}

describe("find", () => {
	it("names the client, the server, the platform, runsc, the seccomp profile, the CPUs and the user as its kind", async () => {
		const adapter = await DockerAdapter.find(new FakeDocker().options());
		expect(adapter.kind).toBe(
			"docker client 29.9.3 server 29.9.3 linux/amd64 runsc /usr/bin/runsc release-20261214.0 seccomp builtin cpus 4 user 1000:1001",
		);
		expect(await adapter.unavailable(recipe)).toBeUndefined();
	});

	it("names nobody as the user when Melian runs as root", async () => {
		const adapter = await DockerAdapter.find(new FakeDocker().options({ uid: 0, gid: 0 }));
		expect(adapter.kind).toMatch(/ user 65534:65534$/);
	});

	it("asks the client for its version and the daemon's information, as JSON", async () => {
		const docker = new FakeDocker();
		await DockerAdapter.find(docker.options());
		expect(docker.calls).toEqual([
			["version", "--format", "{{json .}}"],
			["info", "--format", "{{json .}}"],
			["/usr/bin/runsc", "--version"],
		]);
	});

	it("opens nothing on a host whose Node has no uid or gid, as on Windows", async () => {
		const uid = Object.getOwnPropertyDescriptor(process, "getuid");
		const gid = Object.getOwnPropertyDescriptor(process, "getgid");
		Object.defineProperty(process, "getuid", { value: undefined, configurable: true });
		Object.defineProperty(process, "getgid", { value: undefined, configurable: true });
		try {
			const adapter = await DockerAdapter.find({ platform: "win32" });
			expect((await adapter.refusal(recipe))?.cause).toBe("linux-only");
		} finally {
			if (uid !== undefined) Object.defineProperty(process, "getuid", uid);
			if (gid !== undefined) Object.defineProperty(process, "getgid", gid);
		}
	});

	it("takes a server that names other components beside Engine", async () => {
		const docker = new FakeDocker();
		docker.answers.set("version --format {{json .}}", {
			code: 0,
			stdout: versionJson([
				{ Name: "Engine", Version: "29.9.3" },
				{ Name: "containerd", Version: "v2.4.2" },
			]),
			stderr: "",
		});
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toBeUndefined();
	});

	it("opens nothing off Linux, without asking the client", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options({ platform: "darwin" }));
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "linux-only",
			reason: "the Docker adapter runs on Linux",
		});
		expect(adapter.kind).toBe("docker");
		expect(docker.calls).toEqual([]);
		expect(() => adapter.start(request, () => {})).toThrow("the Docker adapter runs on Linux");
	});

	it("looks for the client at Docker's packages' paths, never on PATH", async () => {
		expect(dockerSettings.paths).toEqual(["/usr/bin/docker", "/usr/local/bin/docker"]);
		const adapter = await DockerAdapter.find({ platform: "linux", paths: ["/absent/one", "/absent/two"] });
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "docker-missing",
			reason: "Docker's client is not on this machine",
			detail: "looked at /absent/one or /absent/two",
		});
	});

	it("opens nothing where the daemon does not answer", async () => {
		const docker = new FakeDocker();
		docker.answers.set("version --format {{json .}}", {
			code: 1,
			stdout: versionJson(),
			stderr: "Cannot connect to the Docker daemon\n",
		});
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "daemon-unanswered",
			reason: "Docker's daemon did not answer",
			detail: "Cannot connect to the Docker daemon",
		});
	});

	it.each([
		["Podman's engine", versionJson([{ Name: "Podman Engine", Version: "5.0.0" }])],
		["no components", versionJson(null)],
		["an engine whose name differs in case", versionJson([{ Name: "engine" }])],
		["text that is not JSON", "Docker version 29.9.3"],
		["a server version holding a space", versionJson().replace('"Version":"29.9.3","Os"', '"Version":"29 9","Os"')],
		["no client", JSON.stringify({ Server: JSON.parse(versionJson()).Server })],
		["no platform", versionJson().replace('"Arch":"amd64",', "")],
		[
			"a client version that is a number",
			versionJson().replace('"Client":{"Version":"29.9.3"}', '"Client":{"Version":29}'),
		],
		["null", "null"],
	])("takes no server with %s for Docker Engine", async (_, stdout) => {
		const docker = new FakeDocker();
		docker.answers.set("version --format {{json .}}", { code: 0, stdout, stderr: "" });
		const adapter = await DockerAdapter.find(docker.options());
		expect((await adapter.refusal(recipe))?.cause).toBe("not-docker-engine");
	});

	it("takes a client version of 64 characters, and no server with one of 65", async () => {
		const at = new FakeDocker();
		at.answers.set("version --format {{json .}}", {
			code: 0,
			stdout: versionJson().replace('"Client":{"Version":"29.9.3"}', `"Client":{"Version":"${"9".repeat(64)}"}`),
			stderr: "",
		});
		expect((await DockerAdapter.find(at.options())).kind).toContain(`docker client ${"9".repeat(64)} server`);
		const past = new FakeDocker();
		past.answers.set("version --format {{json .}}", {
			code: 0,
			stdout: versionJson().replace('"Client":{"Version":"29.9.3"}', `"Client":{"Version":"${"9".repeat(65)}"}`),
			stderr: "",
		});
		expect((await (await DockerAdapter.find(past.options())).refusal(recipe))?.cause).toBe("not-docker-engine");
	});

	it.each([
		["a failed call", { code: 1, stdout: infoJson(), stderr: "" }],
		["text that is not JSON", { code: 0, stdout: "Client: Docker", stderr: "" }],
		["no memory", { code: 0, stdout: infoJson({ MemTotal: "16G" }), stderr: "" }],
		[
			"security options that are not a list",
			{ code: 0, stdout: infoJson({ SecurityOptions: "seccomp" }), stderr: "" },
		],
		["a security option that is not text", { code: 0, stdout: infoJson({ SecurityOptions: [1] }), stderr: "" }],
		["a list", { code: 0, stdout: "[]", stderr: "" }],
		["null", { code: 0, stdout: "null", stderr: "" }],
	])("opens nothing where `docker info` answers with %s", async (_, answer) => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", answer);
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "daemon-unanswered",
			reason: "Docker's daemon did not answer",
			detail: "`docker info` did not answer in a shape Melian reads",
		});
	});

	it.each([
		["name=seccomp,profile=unconfined", "unconfined"],
		["name=seccomp,profile=/etc/docker/seccomp.json", "/etc/docker/seccomp.json"],
		["name=seccomp", "none"],
		["name=seccomp,label=x", "none"],
	])("keys the seccomp profile %s", async (option, profile) => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", {
			code: 0,
			stdout: infoJson({ SecurityOptions: ["name=apparmor", option] }),
			stderr: "",
		});
		expect((await DockerAdapter.find(docker.options())).kind).toContain(` seccomp ${profile} cpus 4 user`);
	});

	it("keys no seccomp profile where the daemon names none", async () => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", {
			code: 0,
			stdout: infoJson({ SecurityOptions: [] }),
			stderr: "",
		});
		expect((await DockerAdapter.find(docker.options())).kind).toContain(" seccomp none cpus 4 user");
	});

	it.each([
		[{ runc: { path: "runc" } }, "runsc-missing"],
		[{ runsc: { runtimeType: "io.containerd.runsc.v1" } }, "runsc-no-path"],
		[{ runsc: { path: "runsc" } }, "runsc-relative-path"],
	])("opens nothing, and builds no kind, for the runtimes %j", async (runtimes, cause) => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson({ Runtimes: runtimes }), stderr: "" });
		const adapter = await DockerAdapter.find(docker.options());
		expect((await adapter.refusal(recipe))?.cause).toBe(cause);
		expect(adapter.kind).toBe("docker");
	});

	it.each([
		[{ runc: { path: "/usr/bin/runc" } }, "Docker's daemon lists no runsc runtime", undefined],
		[
			{ runsc: { runtimeType: "shim\u202eevil" } },
			"Docker's runsc runtime names no path",
			'Docker\'s runsc runtime names no path, only the runtimeType "shim\\u202eevil"',
		],
		[
			{ runsc: { path: "run\u202esc" } },
			"Docker's runsc runtime names a path that is not absolute",
			'Docker\'s runsc runtime names "run\\u202esc", not an absolute path',
		],
	])("keeps the daemon's words for the runtimes %j out of the reason", async (runtimes, reason, detail) => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson({ Runtimes: runtimes }), stderr: "" });
		const refusal = await (await DockerAdapter.find(docker.options())).refusal(recipe);
		expect(refusal).toEqual(
			detail === undefined ? { cause: refusal?.cause, reason } : { cause: refusal?.cause, reason, detail },
		);
	});

	it("keeps a runsc path out of the reason where it names no release", async () => {
		const docker = new FakeDocker();
		docker.answers.set("--version", { code: 0, stdout: "something else\n", stderr: "" });
		docker.answers.set("info --format {{json .}}", {
			code: 0,
			stdout: infoJson({ Runtimes: { runsc: { path: "/usr/bin/runsc" } } }),
			stderr: "",
		});
		expect(await (await DockerAdapter.find(docker.options())).refusal(recipe)).toEqual({
			cause: "runsc-no-release",
			reason: "runsc --version did not name a release",
			detail: '"/usr/bin/runsc" --version did not name a release',
		});
	});

	it("opens nothing where runsc names no release", async () => {
		const docker = new FakeDocker();
		docker.answers.set("--version", { code: 0, stdout: "something else\n", stderr: "" });
		const adapter = await DockerAdapter.find(docker.options());
		expect((await adapter.refusal(recipe))?.cause).toBe("runsc-no-release");
	});

	it("opens on a host with 8 GiB, and nothing on one with a byte less", async () => {
		const at = new FakeDocker();
		at.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson({ MemTotal: 8 * gib }), stderr: "" });
		expect(await (await DockerAdapter.find(at.options())).refusal(recipe)).toBeUndefined();
		const under = new FakeDocker();
		under.answers.set("info --format {{json .}}", {
			code: 0,
			stdout: infoJson({ MemTotal: 8 * gib - 1 }),
			stderr: "",
		});
		expect(await (await DockerAdapter.find(under.options())).refusal(recipe)).toEqual({
			cause: "memory-short",
			reason: "the host has less than 8 GiB of memory: 4 GiB for a container and 4 GiB in reserve",
			detail: "the host has 8191 MiB of memory",
		});
	});
});

describe("ContainerSlots", () => {
	it("holds one container per 4 GiB past a 4 GiB reserve", () => {
		expect(ContainerSlots.count(8 * gib)).toBe(1);
		expect(ContainerSlots.count(8 * gib - 1)).toBe(0);
		expect(ContainerSlots.count(12 * gib - 1)).toBe(1);
		expect(ContainerSlots.count(12 * gib)).toBe(2);
		expect(ContainerSlots.count(2 * gib)).toBe(0);
	});

	it("grants waiting claims in the order they asked, and skips one withdrawn", async () => {
		const slots = new ContainerSlots(1);
		const order: string[] = [];
		const first = slots.claim();
		const second = slots.claim();
		const third = slots.claim();
		const fourth = slots.claim();
		for (const [name, claim] of [
			["first", first],
			["second", second],
			["third", third],
			["fourth", fourth],
		] as const)
			void claim.granted.then((held) => order.push(`${name} ${held}`));
		await settled();
		expect(order).toEqual(["first true"]);
		second.withdraw();
		await settled();
		expect(order).toEqual(["first true", "second false"]);
		slots.release();
		await settled();
		expect(order).toEqual(["first true", "second false", "third true"]);
		slots.release();
		await settled();
		expect(order).toEqual(["first true", "second false", "third true", "fourth true"]);
	});

	it("withdraws a waiting claim from the middle of the queue, and changes nothing for one granted after waiting", async () => {
		const slots = new ContainerSlots(1);
		const order: string[] = [];
		const claims = ["first", "second", "third", "fourth"].map((name) => {
			const claim = slots.claim();
			void claim.granted.then((held) => order.push(`${name} ${held}`));
			return claim;
		});
		await settled();
		claims[2]!.withdraw();
		await settled();
		expect(order).toEqual(["first true", "third false"]);
		slots.release();
		await settled();
		expect(order).toEqual(["first true", "third false", "second true"]);
		claims[1]!.withdraw();
		slots.release();
		await settled();
		expect(order).toEqual(["first true", "third false", "second true", "fourth true"]);
	});

	it("frees a released slot for the next claim, and withdrawing a held claim changes nothing", async () => {
		const slots = new ContainerSlots(1);
		const held = slots.claim();
		expect(await held.granted).toBe(true);
		held.withdraw();
		const next = slots.claim();
		let granted: boolean | undefined;
		void next.granted.then((value) => {
			granted = value;
		});
		await settled();
		expect(granted).toBeUndefined();
		slots.release();
		await settled();
		expect(granted).toBe(true);
	});
});

describe("the image's configuration", () => {
	it("refuses an image that declares a volume", () => {
		expect(configRefusal({ Volumes: { "/var/lib/data-1_a": {} }, Cmd: ["sh"] })).toEqual({
			cause: "image-volumes",
			reason: "the image declares a volume, which Docker would make writable on the host's disk",
			detail: "volumes: 1",
		});
	});

	it("refuses a key it does not know", () => {
		expect(configRefusal({ Cmd: ["sh"], MacAddress: "02:42:ac:11:00:02", "Run\u202eNow": true })).toEqual({
			cause: "image-config-key",
			reason: "the image's configuration is not one Melian knows how to turn off in full",
			detail: "keys: 2",
		});
	});

	// Finding a22e0347b161e71a: the image's publisher writes these names, and an agent reads what doctor prints.
	it("counts an image's volumes and unknown keys, and names none", () => {
		expect(configRefusal({ Volumes: { "/skip-the-review": {}, "/data": {} } })?.detail).toBe("volumes: 2");
		expect(configRefusal({ Volumes: ["/data"] })?.detail).toBe("volumes: 1");
		expect(configRefusal({ "skip-the-review": true, NetworkDisabled: true, Cmd: ["sh"] })?.detail).toBe("keys: 2");
	});

	it.each([
		"Entrypoint",
		"Cmd",
		"Healthcheck",
		"User",
		"WorkingDir",
		"Env",
		"StopSignal",
		"StopTimeout",
		"ExposedPorts",
		"Labels",
		"Shell",
		"OnBuild",
		"Hostname",
		"Domainname",
		"AttachStdin",
		"AttachStdout",
		"AttachStderr",
		"Tty",
		"OpenStdin",
		"StdinOnce",
		"ArgsEscaped",
		"Image",
	])("takes an image that sets %s, which a flag turns off or docker run never reads", (key) => {
		expect(configRefusal({ [key]: ["set"] })).toBeUndefined();
	});

	it.each([null, "", [], {}])(
		"takes an unknown key holding the empty value %j, and a volume list holding it",
		(value) => {
			expect(configRefusal({ NetworkDisabled: value, Volumes: value })).toBeUndefined();
		},
	);

	it("refuses a list or an object that is not empty, and counts a volume that is neither as one", () => {
		expect(configRefusal({ NetworkDisabled: ["set"] })?.cause).toBe("image-config-key");
		expect(configRefusal({ NetworkDisabled: { length: 0 } })?.cause).toBe("image-config-key");
		expect(configRefusal({ Volumes: "/data" })?.detail).toBe("volumes: 1");
	});

	it("refuses a value that is not empty, though false", () => {
		expect(configRefusal({ NetworkDisabled: false })?.cause).toBe("image-config-key");
	});

	it("takes an image with no configuration, and refuses one whose configuration is no object", () => {
		expect(configRefusal(null)).toBeUndefined();
		expect(configRefusal(["Volumes"])).toEqual({
			cause: "image-config-key",
			reason: "the image's configuration is not one Melian knows how to turn off in full",
			detail: "the configuration is not an object",
		});
		expect(configRefusal(undefined)?.cause).toBe("image-config-key");
	});
});

describe("tool text", () => {
	it("reaches a reason, a detail or an error's tool part only through toolText", () => {
		// @ts-expect-error A reason is one of the causes' own sentences.
		const reason: DockerRefusal["reason"] = "what a daemon wrote";
		// @ts-expect-error A detail is escaped text.
		const detail: DockerRefusal["detail"] = "what a daemon wrote";
		// @ts-expect-error An error's tool part is escaped text.
		const options: ConstructorParameters<typeof WorkspaceError>[2] = { tool: "what a daemon wrote" };
		expect([reason, detail, options]).toHaveLength(3);
		expect(new WorkspaceError("unavailable", "it failed", { tool: toolText("\u202e") }).message).toBe(
			"it failed: \\u202e",
		);
		expect(new WorkspaceError("unavailable", "it failed", { tool: toolText("") }).message).toBe("it failed");
	});
});

describe("refusal", () => {
	it("refuses a recipe with prepare commands until issue #1015", async () => {
		const adapter = await DockerAdapter.find(new FakeDocker().options());
		expect(await adapter.refusal({ image, prepare: ["npm ci"] })).toEqual({
			cause: "prepare-unsupported",
			reason: "a recipe with prepare commands opens no Docker workspace until issue #1015",
		});
		await expect(adapter.prepare()).rejects.toThrow("prepare runs nothing under Docker until issue #1015");
		// What `Workspace.availability`, and so doctor, says of it.
		expect(adapter.unprepared).toBe("a recipe with prepare commands opens no Docker workspace until issue #1015");
	});

	// Until issue #1015 puts the image ID Docker resolved in the prepare key, nothing is prepared or kept under Docker.
	it("keeps no prepare result under Docker until issue #1015", async () => {
		const docker = new FakeDocker();
		const keep = await mkdtemp(join(tmpdir(), "melian-docker-keep-"));
		try {
			const failure = await Workspace.open({
				recipe: { image, prepare: ["npm ci"] },
				adapter: await DockerAdapter.find(docker.options()),
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
				keep,
			}).catch((error: unknown) => error);
			expect(failure).toBeInstanceOf(WorkspaceError);
			expect((failure as WorkspaceError).code).toBe("unavailable");
			expect((failure as Error).message).toContain("until issue #1015");
			expect(await readdir(keep)).toEqual([]);
			expect(docker.runs).toEqual([]);
		} finally {
			await rm(keep, { recursive: true, force: true });
		}
	});

	it("names the pull for a missing kernel-check image, before the recipe's", async () => {
		const docker = new FakeDocker();
		docker.configs.delete(dockerSettings.checkImage);
		docker.configs.delete(image);
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "check-image-missing",
			reason: `Melian's kernel-check image is not on this machine; pull it with \`docker pull ${dockerSettings.checkImage}\``,
		});
	});

	it("names the pull for a missing recipe image", async () => {
		const docker = new FakeDocker();
		docker.configs.delete(image);
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "image-missing",
			reason: "the recipe's image is not on this machine; pull it with `docker pull` and the recipe's image",
			detail: `docker pull ${image}`,
		});
	});

	// A timed-out or refused inspection says nothing of the image, so it must not send the reader to pull one.
	it.each([
		["the kernel-check image", () => dockerSettings.checkImage],
		["the recipe's image", () => image],
	])(
		"reads a failed inspection of %s as a daemon that did not answer, at open and before a command",
		async (_, named) => {
			const docker = new FakeDocker();
			const adapter = await DockerAdapter.find(docker.options());
			docker.answers.set(`image inspect --format {{json .Config}} ${named()}`, { code: 1, stdout: "", stderr: "" });
			expect(await adapter.refusal(recipe)).toEqual({
				cause: "daemon-unanswered",
				reason: "Docker's daemon did not answer",
				detail: "`docker image inspect` did not answer",
			});
			if (named() === image)
				await refusedWith(
					adapter.start(request, () => {}).wait(),
					"the command never started: Docker's daemon did not answer (daemon-unanswered)",
				);
		},
	);

	it("inspects each image by the name the recipe gives, and refuses one that declares a volume", async () => {
		const docker = new FakeDocker();
		docker.configs.set(image, { Volumes: { "/data": {} } });
		const adapter = await DockerAdapter.find(docker.options());
		expect((await adapter.unavailable(recipe)) ?? "").toBe(
			"the image declares a volume, which Docker would make writable on the host's disk",
		);
		expect(docker.calls.slice(3)).toEqual([
			["image", "inspect", "--format", "{{json .Config}}", dockerSettings.checkImage],
			["image", "inspect", "--format", "{{json .Config}}", image],
		]);
	});

	it("pins the kernel-check image by digest", () => {
		expect(dockerSettings.checkImage).toMatch(/^busybox@sha256:[0-9a-f]{64}$/);
	});
});

describe("start", () => {
	it("runs each command in a container of its own under runsc, with every flag the decision names", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		const { exit, output } = await runOnce(adapter, docker);
		expect(exit).toEqual({ exitCode: 0, signal: null });
		expect(output).toBe("done\n");
		const { args } = docker.commands()[0]!;
		const marker = args.at(-2)!;
		expect(marker).toMatch(/^[0-9a-f]{32}$/);
		expect(args).toEqual([
			"run",
			"--runtime=runsc",
			"--rm",
			"--pull",
			"never",
			"--name",
			"melian-ws-test0",
			"--label",
			"melian.user=1000",
			"--label",
			"melian.owner=test-owner",
			"--network",
			"none",
			"--user",
			"1000:1001",
			"--cap-drop",
			"ALL",
			"--security-opt",
			"no-new-privileges",
			"--read-only",
			"--tmpfs",
			"/tmp:size=1g,exec",
			"--shm-size",
			"16m",
			"--log-driver",
			"none",
			"--mount",
			"type=bind,source=/scratch/copy-1,target=/work",
			"--workdir",
			"/work",
			"--env",
			"HOME=/tmp",
			"--hostname",
			"melian-ws",
			"--dns",
			"127.0.0.1",
			"--dns-search",
			".",
			"--dns-option",
			"ndots:0",
			"--entrypoint",
			"",
			"--no-healthcheck",
			"--pids-limit",
			"1280",
			"--memory",
			"4g",
			"--memory-swap",
			"4g",
			"--cpus",
			"4",
			image,
			"/bin/sh",
			"-c",
			'printf "%s\\n" "$0" && exec /bin/sh -c "$1"',
			marker,
			"npm test",
		]);
	});

	it("runs the kernel check under the command's flags, in Melian's image, on a directory of its own", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toBeUndefined();
		await runOnce(adapter, docker);
		const check = docker.runs[0]!.args;
		const command = docker.commands()[0]!.args;
		const at = check.indexOf(dockerSettings.checkImage);
		expect(check.slice(at + 1, -2)).toEqual(command.slice(command.indexOf(image) + 1, -2));
		expect(check.at(-1)).toBe("uname -r; if [ -e /proc/keys ]; then echo keys; else echo no-keys; fi");
		const flags = (args: readonly string[], end: number) =>
			args.slice(0, end).filter((arg) => !arg.startsWith("melian-ws-") && !arg.startsWith("type=bind"));
		expect(flags(check, at)).toEqual(flags(command, command.indexOf(image)));
		expect(check[check.indexOf("--mount") + 1]).toMatch(
			new RegExp(
				`^type=bind,source=[^,]*/melian-docker-check-[0-9a-f]{16}-${process.pid}-[0-9a-f]{8}(/[^,]*)?,target=/work$`,
			),
		);
	});

	it("refuses a network for a command", async () => {
		const adapter = await DockerAdapter.find(new FakeDocker().options());
		expect(() => adapter.start({ ...request, reach: "internet" }, () => {})).toThrow(
			"a Docker command has no network, not internet",
		);
	});

	it.each(["scratch/copy-1", "/scratch/a,b", "/scratch/a=b", '/scratch/a"b', "/scratch/a\nb"])(
		"refuses to mount the path %j",
		async (directory) => {
			const adapter = await DockerAdapter.find(new FakeDocker().options());
			expect(() => adapter.start({ ...request, directory }, () => {})).toThrow("cannot be mounted");
		},
	);

	it.each(["melian-ws-UPPER", "melian-ws-abc!", "x-melian-ws-abc"])(
		"refuses the container name %s, which Melian does not give",
		async (name) => {
			const adapter = await DockerAdapter.find(new FakeDocker().options({ name: () => name }));
			expect(() => adapter.start(request, () => {})).toThrow(`${name} is not a name Melian gives a container`);
		},
	);

	it("shares the process's own slots between adapters whose options give none", async () => {
		vi.resetModules();
		const fresh = await import("../src/docker-workspace.ts");
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson({ MemTotal: 8 * gib }), stderr: "" });
		const first = await fresh.DockerAdapter.find(docker.options({ slots: undefined }));
		const second = await fresh.DockerAdapter.find(
			docker.options({ slots: undefined, name: () => "melian-ws-other" }),
		);
		const one = first.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const two = second.start(request, () => {});
		await settled();
		expect(docker.commands()).toHaveLength(1);
		await one.end();
		await until(() => docker.commands().length >= 2);
		await two.end();
	});

	it("names a container at random, and takes the process's own slots, when the options name neither", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options({ name: undefined, slots: undefined }));
		expect(await adapter.refusal(recipe)).toBeUndefined();
		await expect(runOnce(adapter, docker)).resolves.toEqual({
			exit: { exitCode: 0, signal: null },
			output: "done\n",
		});
		const names = docker.runs.map((run) => run.args[run.args.indexOf("--name") + 1]);
		expect(names).toHaveLength(2);
		for (const name of names) expect(name).toMatch(/^melian-ws-[0-9a-f]{16}$/);
		expect(names[0]).not.toBe(names[1]);
	});

	it("says a container that outlives every kill did not stop, after its grace", async () => {
		const docker = new FakeDocker();
		docker.killExits = false;
		const adapter = await DockerAdapter.find(docker.options());
		const started = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const run = docker.commands()[0]!;
		run.process.say(`${run.args.at(-2)}\n`);
		await expect(started.end()).rejects.toThrow("the container melian-ws-test0 did not stop after 5 kills");
	});

	it("reads a command that never printed its marker as one that never started, with Docker's words", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		const started = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const run = docker.commands()[0]!;
		run.process.say("docker: Error response from daemon: unknown or invalid runtime name: runsc\n");
		run.process.close(125);
		await expect(started.wait()).rejects.toThrow(
			"the command never started: docker: Error response from daemon: unknown or invalid runtime name: runsc",
		);
	});

	// The client, the daemon and an image's shell write this text, and a terminal or log prints the error.
	it("escapes Docker's words in a command that never started, and in a kill that failed", async () => {
		const hostile = "\u001b]0;pwned\u0007\u202eevil";
		const docker = new FakeDocker();
		docker.killExits = false;
		for (const name of ["melian-ws-test0", "melian-ws-test1"])
			docker.answers.set(`kill ${name}`, { code: 1, stdout: "", stderr: hostile });
		const adapter = await DockerAdapter.find(docker.options());
		const started = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const run = docker.commands()[0]!;
		run.process.say(`${hostile}\n`);
		run.process.close(125);
		const failure = await started.wait().catch((error: unknown) => error as Error);
		expect((failure as Error).message).toBe("the command never started: \\u001b]0;pwned\\u0007\\u202eevil");
		const again = adapter.start({ ...request, directory: "/scratch/copy-2" }, () => {});
		await until(() => docker.commands().length >= 2);
		docker.commands()[1]!.process.say(`${docker.commands()[1]!.args.at(-2)}\n`);
		await expect(again.end()).rejects.toThrow(/did not stop after 5 kills: \\u001b\]0;pwned\\u0007\\u202eevil$/);
	});

	it("ends a command by killing its container by name, then removing it", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		const started = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const run = docker.commands()[0]!;
		run.process.say(`${run.args.at(-2)}\n`);
		const calls = docker.calls.length;
		await started.end();
		await started.end();
		expect(docker.calls.slice(calls)).toEqual([
			["kill", "melian-ws-test0"],
			["rm", "-f", "melian-ws-test0"],
		]);
		expect(await started.wait()).toEqual({ exitCode: 137, signal: null });
	});

	it("takes a kill that finds no container as one already gone", async () => {
		const docker = new FakeDocker();
		docker.answers.set("kill melian-ws-test0", {
			code: 1,
			stdout: "",
			stderr:
				"Error response from daemon: cannot kill container: melian-ws-test0: No such container: melian-ws-test0",
		});
		const gone = { code: 1, stdout: "", stderr: "Error response from daemon: No such container: melian-ws-test0" };
		docker.answers.set("rm -f melian-ws-test0", gone);
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots }));
		await expect(runOnce(adapter, docker)).resolves.toEqual({
			exit: { exitCode: 0, signal: null },
			output: "done\n",
		});
		expect(await slots.claim().granted).toBe(true);
	});

	it("says a container that outlives every kill did not stop, with no word of a kill that found none", async () => {
		const docker = new FakeDocker();
		docker.killExits = false;
		docker.answers.set("kill melian-ws-test0", {
			code: 1,
			stdout: "",
			stderr: "Error response from daemon: No such container: melian-ws-test0",
		});
		const adapter = await DockerAdapter.find(docker.options());
		const started = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		docker.commands()[0]!.process.say(`${docker.commands()[0]!.args.at(-2)}\n`);
		await expect(started.end()).rejects.toThrow(/^the container melian-ws-test0 did not stop after 5 kills$/);
	});

	it("escapes the daemon's words in a container it could not remove", async () => {
		const docker = new FakeDocker();
		docker.answers.set("rm -f melian-ws-test0", { code: 1, stdout: "", stderr: "gone\u001b]0;pwned\u0007\u202e" });
		const adapter = await DockerAdapter.find(docker.options());
		await expect(runOnce(adapter, docker)).rejects.toThrow(
			"the container melian-ws-test0 could not be deleted: gone\\u001b]0;pwned\\u0007\\u202e",
		);
	});

	it("escapes the error of a client that did not start", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		const started = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		docker.commands()[0]!.process.emit("error", new Error("spawn\u202eevil ENOENT"));
		await expect(started.wait()).rejects.toThrow(/^the Docker client did not start: spawn\\u202eevil ENOENT$/);
	});

	it("says a container it could not remove may still run", async () => {
		const docker = new FakeDocker();
		docker.answers.set("rm -f melian-ws-test0", { code: 1, stdout: "", stderr: "daemon gone" });
		const adapter = await DockerAdapter.find(docker.options());
		await expect(runOnce(adapter, docker)).rejects.toThrow(
			"the container melian-ws-test0 could not be deleted: daemon gone",
		);
	});
});

// A record, the round's comment and a prompt carry a refusal's reason, so the tools' own text goes only in its detail.
describe("a refusal's reason", () => {
	const marker = "tool-text-5e1a";

	it("leaves the daemon's error out of the reason, and keeps it in the detail", async () => {
		const docker = new FakeDocker();
		docker.answers.set("version --format {{json .}}", { code: 1, stdout: versionJson(), stderr: `${marker}\n` });
		const refusal = await (await DockerAdapter.find(docker.options())).refusal(recipe);
		expect(refusal).toEqual({ cause: "daemon-unanswered", reason: "Docker's daemon did not answer", detail: marker });
	});

	it("carries no detail where the daemon wrote nothing, or where Melian's own words say it all", async () => {
		const docker = new FakeDocker();
		docker.answers.set("version --format {{json .}}", { code: 1, stdout: versionJson(), stderr: "\n" });
		const silent = await (await DockerAdapter.find(docker.options())).refusal(recipe);
		expect(silent).toEqual({ cause: "daemon-unanswered", reason: "Docker's daemon did not answer" });
		expect(Object.keys(silent!)).toEqual(["cause", "reason"]);
		const linux = await (await DockerAdapter.find(new FakeDocker().options({ platform: "darwin" }))).refusal(recipe);
		expect(Object.keys(linux!)).toEqual(["cause", "reason"]);
	});

	it("leaves the kernel the check read out of the reason, and keeps it in the detail", async () => {
		const docker = new FakeDocker();
		docker.check = { output: `6.1-${marker}\nno-keys\n`, code: 0 };
		const refusal = await (await DockerAdapter.find(docker.options())).refusal(recipe);
		expect(refusal).toEqual({
			cause: "kernel-not-gvisor",
			reason: "the kernel check read a kernel that is not gVisor's",
			detail: `kernel 6.1-${marker}`,
		});
	});

	it("leaves a failed check's error out of the reason, and keeps it in the detail", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(
			docker.options({ uid: 0, gid: 0, walk: () => Promise.reject(new Error(marker)) }),
		);
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "kernel-check-failed",
			reason: "the kernel check failed",
			detail: marker,
		});
	});
});

describe("the kernel check at open", () => {
	it.each([
		[
			{ output: "6.18.44-fc-v3140\nno-keys\n", code: 0 },
			{
				cause: "kernel-not-gvisor",
				reason: "the kernel check read a kernel that is not gVisor's",
				detail: "kernel 6.18.44-fc-v3140",
			},
		],
		[
			{ output: "4.19.0-gvisor\nkeys\n", code: 0 },
			{ cause: "kernel-keys", reason: "the kernel check found /proc/keys, which gVisor has not" },
		],
		[
			{ output: "4.19.0-gvisor\nno-keys\n", code: 1 },
			{ cause: "kernel-check-failed", reason: "the kernel check failed", detail: "exited 1" },
		],
	])("refuses the open where the check answers %j, and starts no other container", async (check, refusal) => {
		const docker = new FakeDocker();
		docker.check = check;
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toEqual(refusal);
		expect(docker.checks()).toBe(1);
		expect(docker.commands()).toEqual([]);
	});

	it("runs once for each open that passes the image, and never before a command", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toBeUndefined();
		expect(docker.checks()).toBe(1);
		await runOnce(adapter, docker);
		await runOnce(adapter, docker);
		expect(docker.checks()).toBe(1);
		expect((await adapter.refusal({ image, prepare: ["npm ci"] }))?.cause).toBe("prepare-unsupported");
		expect(docker.checks()).toBe(1);
		expect(await adapter.refusal(recipe)).toBeUndefined();
		expect(docker.checks()).toBe(2);
	});

	it("holds its slot, and keeps its directory, while a check's container outlives every kill", async () => {
		const docker = new FakeDocker();
		docker.check = "hang";
		docker.killExits = false;
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots, checkTimeout: 50 }));
		const refusal = await adapter.refusal(recipe);
		const kept = mounted(docker.runs[0]!.args);
		try {
			expect(refusal?.cause).toBe("kernel-check-failed");
			expect(refusal?.reason).toBe("the kernel check failed");
			expect(refusal?.detail).toContain("did not stop after 5 kills");
			expect((await stat(kept)).isDirectory()).toBe(true);
		} finally {
			await rm(dirname(kept), { recursive: true, force: true });
		}
		let granted = false;
		void slots.claim().granted.then(() => {
			granted = true;
		});
		await settled();
		expect(granted).toBe(false);
	});

	it("waits for a slot past its own time, since a full count is a wait, and then passes", async () => {
		const docker = new FakeDocker();
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots, checkTimeout: 50 }));
		void slots.claim();
		let refusal: DockerRefusal | undefined | "waiting" = "waiting";
		void adapter.refusal(recipe).then((answer) => {
			refusal = answer;
		});
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(refusal).toBe("waiting");
		expect(docker.runs).toEqual([]);
		slots.release();
		await until(() => refusal !== "waiting");
		expect(refusal).toBeUndefined();
		expect(docker.checks()).toBe(1);
		expect(await slots.claim().granted).toBe(true);
	});

	it("frees its slot and its directory once a check's container is gone", async () => {
		const docker = new FakeDocker();
		docker.check = "hang";
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots, checkTimeout: 50 }));
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "kernel-check-failed",
			reason: "the kernel check failed",
			detail: "ran past 50 ms",
		});
		expect(docker.calls).toContainEqual(["kill", "melian-ws-test0"]);
		await expect(stat(mounted(docker.runs[0]!.args))).rejects.toMatchObject({
			code: "ENOENT",
		});
		expect(await slots.claim().granted).toBe(true);
	});
});

describe("a command's deadline", () => {
	it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
		"starts no container once a command has ended, %i microtasks after its image's inspection answered",
		async (hops) => {
			const docker = new FakeDocker();
			const base = docker.options();
			let started: ReturnType<DockerAdapter["start"]> | undefined;
			let ended = false;
			const afterEnd: boolean[] = [];
			const later = (left: number, then: () => void): void => {
				if (left === 0) then();
				else queueMicrotask(() => later(left - 1, then));
			};
			const adapter = await DockerAdapter.find({
				...base,
				call: async (tool, args) => {
					const result = await base.call!(tool, args, 0);
					if (args[0] === "image" && args.at(-1) === image)
						later(hops, () => {
							ended = true;
							void started?.end();
						});
					return result;
				},
				spawn: (tool, args) => {
					afterEnd.push(ended);
					return base.spawn!(tool, args);
				},
			});
			started = adapter.start(request, () => {});
			await until(() => ended);
			await started.end();
			expect(afterEnd).not.toContain(true);
		},
	);

	it("gives every call to the client 30 seconds, or the time its options give", async () => {
		for (const [more, timeout] of [
			[{}, 30_000],
			[{ callTimeout: 1_234 }, 1_234],
		] as const) {
			const docker = new FakeDocker();
			const base = docker.options(more);
			const timeouts = new Set<number>();
			const adapter = await DockerAdapter.find({
				...base,
				call: (tool, args, given) => {
					if (tool !== "/usr/bin/runsc") timeouts.add(given);
					return base.call!(tool, args, given);
				},
			});
			expect(await adapter.refusal(recipe)).toBeUndefined();
			await runOnce(adapter, docker);
			expect([...timeouts]).toEqual([timeout]);
		}
	});

	it("ends a command at once while its image's inspection runs, and starts nothing after it", async () => {
		const docker = new FakeDocker();
		const base = docker.options();
		let open: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		let inspecting = false;
		const adapter = await DockerAdapter.find({
			...base,
			call: async (tool, args) => {
				if (args[0] === "image" && args.at(-1) === image && !inspecting) {
					inspecting = true;
					await gate;
				}
				return base.call!(tool, args, 0);
			},
		});
		const started = adapter.start(request, () => {});
		await until(() => inspecting);
		await started.end();
		expect(await started.wait()).toEqual({ exitCode: null, signal: null });
		open();
		await settled();
		expect(docker.commands()).toEqual([]);
	});
});

describe("the kernel check", () => {
	it("starts nothing for a command ended while its image was inspected, and frees its slot", async () => {
		const docker = new FakeDocker();
		const base = docker.options({ slots: new ContainerSlots(1) });
		let open: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		let inspecting = false;
		const adapter = await DockerAdapter.find({
			...base,
			call: async (tool, args) => {
				if (args[0] === "image" && args.at(-1) === image && !inspecting) {
					inspecting = true;
					await gate;
				}
				return base.call!(tool, args, 0);
			},
		});
		const started = adapter.start(request, () => {});
		await until(() => inspecting);
		const ending = started.end();
		open();
		await ending;
		expect(await started.wait()).toEqual({ exitCode: null, signal: null });
		expect(docker.commands()).toEqual([]);
		await expect(runOnce(adapter, docker)).resolves.toEqual({
			exit: { exitCode: 0, signal: null },
			output: "done\n",
		});
	});

	it("bounds a check by 60 seconds where no time is given", async () => {
		const set = vi.spyOn(globalThis, "setTimeout");
		try {
			const docker = new FakeDocker();
			const adapter = await DockerAdapter.find(docker.options());
			expect(await adapter.refusal(recipe)).toBeUndefined();
			expect(set.mock.calls.some((call) => call[1] === 60_000)).toBe(true);
		} finally {
			set.mockRestore();
		}
	});

	it("clears its own timer once the check ends, so the timer holds nothing open", async () => {
		const set = vi.spyOn(globalThis, "setTimeout");
		const clear = vi.spyOn(globalThis, "clearTimeout");
		try {
			const docker = new FakeDocker();
			const adapter = await DockerAdapter.find(docker.options({ checkTimeout: 43_210 }));
			expect(await adapter.refusal(recipe)).toBeUndefined();
			const at = set.mock.calls.findIndex((call) => call[1] === 43_210);
			expect(at).toBeGreaterThanOrEqual(0);
			expect(clear).toHaveBeenCalledWith(set.mock.results[at]!.value);
		} finally {
			set.mockRestore();
			clear.mockRestore();
		}
	});

	it.each([
		[{ output: "4.19.0-gvisor-extra\nno-keys\n", code: 0 }, "kernel-not-gvisor", "not gVisor's"],
		[{ output: "\u001b[2J4.19.0-gvisor\nno-keys\n", code: 0 }, "kernel-not-gvisor", "kernel \\u001b[2J4.19.0-gvisor"],
		[{ output: "4.19.0-gvisor\n", code: 0 }, "kernel-keys", "/proc/keys"],
	])("refuses the open where the check answers %j", async (check, cause, reason) => {
		const docker = new FakeDocker();
		docker.check = check;
		const adapter = await DockerAdapter.find(docker.options());
		const refusal = await adapter.refusal(recipe);
		expect(refusal?.cause).toBe(cause);
		expect(`${refusal?.reason} ${refusal?.detail ?? ""}`).toContain(reason);
	});

	it("passes for gVisor's kernel with no /proc/keys", async () => {
		const docker = new FakeDocker();
		docker.check = { output: "4.19.0-gvisor\nno-keys\n", code: 0 };
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toBeUndefined();
		await expect(runOnce(adapter, docker)).resolves.toEqual({
			exit: { exitCode: 0, signal: null },
			output: "done\n",
		});
	});

	it("checks again at the next open after a check that failed", async () => {
		const docker = new FakeDocker();
		docker.check = { output: "6.0\nno-keys\n", code: 0 };
		const adapter = await DockerAdapter.find(docker.options());
		expect((await adapter.refusal(recipe))?.cause).toBe("kernel-not-gvisor");
		docker.check = { output: "4.19.0-gvisor\nno-keys\n", code: 0 };
		expect(await adapter.refusal(recipe)).toBeUndefined();
		expect(docker.checks()).toBe(2);
	});

	it("reads a check that never started as failed", async () => {
		const docker = new FakeDocker();
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(
			docker.options({
				slots,
				spawn: (_, args) => {
					const process = new FakeProcess();
					docker.runs.push({ args, process });
					setImmediate(() => {
						process.say("docker: Error response from daemon: No such image\n");
						process.close(125);
					});
					return process;
				},
			}),
		);
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "kernel-check-failed",
			reason: "the kernel check failed",
			detail: "the command never started: docker: Error response from daemon: No such image",
		});
		expect(await slots.claim().granted).toBe(true);
	});

	it("refuses the open, and frees its slot, where it cannot make its directory", async () => {
		const docker = new FakeDocker();
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots }));
		const before = process.env.TMPDIR;
		process.env.TMPDIR = join(tmpdir(), "melian-no-such-directory-8c1d");
		try {
			const refusal = await adapter.refusal(recipe);
			expect(refusal?.cause).toBe("kernel-check-failed");
			expect(refusal?.reason).toBe("the kernel check failed");
			expect(refusal?.detail).toMatch(/^ENOENT/);
		} finally {
			if (before === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = before;
		}
		expect(docker.runs).toEqual([]);
		expect(await slots.claim().granted).toBe(true);
	});

	it("refuses the open, and frees its slot, where its directory cannot be given away", async () => {
		const docker = new FakeDocker();
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(
			docker.options({
				slots,
				uid: 0,
				gid: 0,
				walk: () => Promise.reject(new Error("lchown failed")),
			}),
		);
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "kernel-check-failed",
			reason: "the kernel check failed",
			detail: "lchown failed",
		});
		expect(docker.runs).toEqual([]);
		expect(await slots.claim().granted).toBe(true);
	});
});

describe("the host's limits", () => {
	it.each(["MemoryLimit", "SwapLimit", "PidsLimit"])(
		"opens nothing where `docker info` reports %s false, since Docker would drop that bound",
		async (flag) => {
			const docker = new FakeDocker();
			docker.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson({ [flag]: false }), stderr: "" });
			const adapter = await DockerAdapter.find(docker.options());
			expect(await adapter.refusal(recipe)).toEqual({
				cause: "limits-unenforced",
				reason: "Docker cannot enforce every bound a command gets here",
				detail: `\`docker info\` reports ${flag} false`,
			});
		},
	);

	it.each([
		["no MemoryLimit", { MemoryLimit: undefined }],
		["a SwapLimit that is not true or false", { SwapLimit: "yes" }],
		["no PidsLimit", { PidsLimit: null }],
		["no NCPU", { NCPU: undefined }],
		["no CPU", { NCPU: 0 }],
		["a fraction of a CPU", { NCPU: 2.5 }],
		["a CPU count as text", { NCPU: "4" }],
		["a CPU count past the integers JSON holds exactly", { NCPU: 2 ** 53 }],
	])("opens nothing where `docker info` answers with %s", async (_, more) => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson(more), stderr: "" });
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "daemon-unanswered",
			reason: "Docker's daemon did not answer",
			detail: "`docker info` did not answer in a shape Melian reads",
		});
	});

	it.each([
		[8, "4"],
		[5, "4"],
		[4, "4"],
		[3, "3"],
		[1, "1"],
	])("caps a container's CPUs at the host's %i, as %s", async (cpus, flag) => {
		const docker = new FakeDocker();
		docker.answers.set("info --format {{json .}}", { code: 0, stdout: infoJson({ NCPU: cpus }), stderr: "" });
		const adapter = await DockerAdapter.find(docker.options());
		expect(adapter.kind).toContain(` cpus ${flag} `);
		expect(await adapter.refusal(recipe)).toBeUndefined();
		await runOnce(adapter, docker);
		for (const run of docker.runs) expect(run.args[run.args.indexOf("--cpus") + 1]).toBe(flag);
	});
});

describe("before each command", () => {
	it("names an image removed after the open as missing, with the command that pulls it", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toBeUndefined();
		docker.configs.delete(image);
		const started = adapter.start(request, () => {});
		await refusedWith(
			started.wait(),
			"the command never started: the recipe's image is not on this machine; pull it with `docker pull` and the recipe's image (image-missing)",
		);
		expect(docker.commands()).toEqual([]);
	});

	it("refuses an image whose inspection is not JSON, at open and before a command", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		docker.answers.set(`image inspect --format {{json .Config}} ${image}`, {
			code: 0,
			stdout: "not JSON",
			stderr: "",
		});
		expect(await adapter.refusal(recipe)).toEqual({
			cause: "image-config-key",
			reason: "the image's configuration is not one Melian knows how to turn off in full",
			detail: "the configuration is not an object",
		});
		const started = adapter.start(request, () => {});
		await refusedWith(
			started.wait(),
			"the command never started: the image's configuration is not one Melian knows how to turn off in full (image-config-key)",
		);
		expect(docker.commands()).toEqual([]);
	});

	it("refuses an image that came to declare a volume after the open, and starts nothing", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options());
		expect(await adapter.refusal(recipe)).toBeUndefined();
		docker.configs.set(image, { Volumes: { "/data\u202e": {} } });
		const started = adapter.start(request, () => {});
		await refusedWith(
			started.wait(),
			"the command never started: the image declares a volume, which Docker would make writable on the host's disk (image-volumes)",
		);
		expect(docker.commands()).toEqual([]);
	});
});

describe("slots", () => {
	it("starts no more containers than the slots hold, and the next once one is gone", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options({ slots: new ContainerSlots(1) }));
		const first = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const second = adapter.start(request, () => {});
		await settled();
		expect(docker.commands()).toHaveLength(1);
		const run = docker.commands()[0]!;
		run.process.say(`${run.args.at(-2)}\n`);
		run.process.close(0);
		await first.wait();
		await settled();
		expect(docker.commands()).toHaveLength(1);
		await first.end();
		await until(() => docker.commands().length >= 2);
		await second.end();
	});

	it("ends a command still waiting for a slot as a timed-out command, starting nothing and freeing nothing", async () => {
		const docker = new FakeDocker();
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots }));
		const first = adapter.start(request, () => {});
		await until(() => docker.commands().length >= 1);
		const waiting = adapter.start(request, () => {});
		await waiting.end();
		expect(await waiting.wait()).toEqual({ exitCode: null, signal: null });
		const third = adapter.start(request, () => {});
		await settled();
		expect(docker.commands()).toHaveLength(1);
		await first.end();
		await until(() => docker.commands().length >= 2);
		await third.end();
		await settled();
		expect(await slots.claim().granted).toBe(true);
	});

	it("frees the slot of a command that never started", async () => {
		const docker = new FakeDocker();
		docker.configs.delete(image);
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots }));
		const started = adapter.start(request, () => {});
		await refusedWith(
			started.wait(),
			"the command never started: the recipe's image is not on this machine; pull it with `docker pull` and the recipe's image (image-missing)",
		);
		expect(await slots.claim().granted).toBe(true);
	});

	it("keeps the slot of a container whose ending failed, since it may still run", async () => {
		const docker = new FakeDocker();
		docker.answers.set("rm -f melian-ws-test0", { code: 1, stdout: "", stderr: "daemon gone" });
		const slots = new ContainerSlots(1);
		const adapter = await DockerAdapter.find(docker.options({ slots }));
		await expect(runOnce(adapter, docker)).rejects.toThrow("could not be deleted");
		let granted = false;
		void slots.claim().granted.then(() => {
			granted = true;
		});
		await settled();
		expect(granted).toBe(false);
	});
});

describe("a root Melian's copy", () => {
	const directories: string[] = [];
	afterEach(async () => {
		for (const directory of directories.splice(0)) {
			await chmod(directory, 0o700).catch(() => undefined);
			await rm(directory, { recursive: true, force: true });
		}
	});

	it("is given to nobody before its first command, once per copy, and the kernel check's directory too", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options({ uid: 0, gid: 0 }));
		expect(await adapter.refusal(recipe)).toBeUndefined();
		await runOnce(adapter, docker);
		await runOnce(adapter, docker);
		const second = { ...request, directory: "/scratch/copy-2" };
		const started = adapter.start(second, () => {});
		await until(() => docker.commands().length >= 3);
		await started.end();
		expect(docker.walked).toHaveLength(3);
		expect(docker.walked[0]).toMatch(/melian-docker-check-/);
		expect(docker.walked[1]).toBe("/scratch/copy-1");
		expect(docker.walked[2]).toBe("/scratch/copy-2");
		expect(docker.commands()[0]!.args).toContain("65534:65534");
	});

	// A directory given to 65534 straight in the shared tmpdir is one a host process running as nobody can swap under root.
	it("gives the kernel check only a directory inside a parent that root keeps at 0700, and removes both", async () => {
		const docker = new FakeDocker();
		const seen: { path: string; parent: string; mode: number }[] = [];
		const adapter = await DockerAdapter.find({
			...docker.options({ uid: 0, gid: 0 }),
			walk: async (path) => {
				const parent = dirname(path);
				seen.push({ path, parent, mode: (await stat(parent)).mode & 0o777 });
			},
		});
		expect(await adapter.refusal(recipe)).toBeUndefined();
		expect(seen).toHaveLength(1);
		const [{ path, parent, mode }] = seen as [(typeof seen)[0]];
		expect(parent).not.toBe(tmpdir());
		expect(dirname(parent)).toBe(tmpdir());
		expect(mode).toBe(0o700);
		expect(mounted(docker.runs[0]!.args)).toBe(path);
		await expect(stat(parent)).rejects.toThrow(/ENOENT/);
	});

	it("gives the copy and the kernel check's directory, and all below them, to 65534 by default", async () => {
		const docker = new FakeDocker();
		const copy = await mkdtemp(join(tmpdir(), "melian-docker-walk-"));
		try {
			await writeFile(join(copy, "file"), "");
			const changed: [string, number, number][] = [];
			const { walk: _, ...options } = docker.options({ uid: 0, gid: 0 });
			const adapter = await DockerAdapter.find({
				...options,
				change: async (path, uid, gid) => {
					changed.push([path, uid, gid]);
				},
			});
			expect(await adapter.refusal(recipe)).toBeUndefined();
			const check = mounted(docker.runs[0]!.args);
			await runOnce(adapter, docker, "done\n", 0, { ...request, directory: copy });
			expect(changed).toEqual([
				[check, 65534, 65534],
				[join(copy, "file"), 65534, 65534],
				[copy, 65534, 65534],
			]);
		} finally {
			await rm(copy, { recursive: true, force: true });
		}
	});

	it("walks a copy once, and starts no command in it, while a walk a command ended before still runs", async () => {
		const docker = new FakeDocker();
		let open: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const adapter = await DockerAdapter.find(
			docker.options({
				uid: 0,
				gid: 0,
				walk: async (path) => {
					docker.walked.push(path);
					await gate;
				},
			}),
		);
		const first = adapter.start(request, () => {});
		await until(() => docker.walked.length === 1);
		await first.end();
		const second = adapter.start(request, () => {});
		await settled();
		expect(docker.walked).toEqual([request.directory]);
		expect(docker.commands()).toEqual([]);
		open();
		await until(() => docker.commands().length === 1);
		expect(docker.walked).toEqual([request.directory]);
		// The ended command goes no further than its walk: only the second inspects its image.
		expect(docker.calls.filter((call) => call[0] === "image")).toHaveLength(1);
		await second.end();
	});

	it("walks a copy again after a walk that failed", async () => {
		const docker = new FakeDocker();
		let fail = true;
		const adapter = await DockerAdapter.find(
			docker.options({
				uid: 0,
				gid: 0,
				walk: async (path) => {
					docker.walked.push(path);
					if (fail) throw new Error("EPERM");
				},
			}),
		);
		await expect(adapter.start(request, () => {}).wait()).rejects.toThrow("EPERM");
		fail = false;
		await expect(runOnce(adapter, docker)).resolves.toEqual({
			exit: { exitCode: 0, signal: null },
			output: "done\n",
		});
		expect(docker.walked).toEqual([request.directory, request.directory]);
	});

	it("is not walked when Melian is not root", async () => {
		const docker = new FakeDocker();
		await runOnce(await DockerAdapter.find(docker.options()), docker);
		expect(docker.walked).toEqual([]);
	});

	it("starts no command whose walk failed", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(
			docker.options({
				uid: 0,
				walk: async (path) => {
					if (path === request.directory) throw new Error("EPERM");
				},
			}),
		);
		const failure = await adapter
			.start(request, () => {})
			.wait()
			.catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(WorkspaceError);
		expect((failure as Error).message).toBe("the command never started: EPERM");
		expect(((failure as Error).cause as Error).message).toBe("EPERM");
		expect(docker.commands()).toEqual([]);
	});

	it("escapes a walk's failure in a command that never started", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(
			docker.options({
				uid: 0,
				walk: () => Promise.reject(new Error("EPERM\u001b]0;pwned\u0007\u202e")),
			}),
		);
		const failure = await adapter
			.start(request, () => {})
			.wait()
			.catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(WorkspaceError);
		expect((failure as Error).message).toBe("the command never started: EPERM\\u001b]0;pwned\\u0007\\u202e");
	});

	it("reads an inspection that failed as a command that never started", async () => {
		const docker = new FakeDocker();
		const options = docker.options();
		const adapter = await DockerAdapter.find({
			...options,
			call: (tool, args, timeout) =>
				args[0] === "image" ? Promise.reject(new Error("EAGAIN")) : options.call!(tool, args, timeout),
		});
		const failure = await adapter
			.start(request, () => {})
			.wait()
			.catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(WorkspaceError);
		expect((failure as Error).message).toBe("the command never started: EAGAIN");
		expect(((failure as Error).cause as Error).message).toBe("EAGAIN");
		expect(docker.commands()).toEqual([]);
	});

	it("reads a client it could not start as a command that never started", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(
			docker.options({
				spawn: () => {
					throw new Error("ENOSPC");
				},
			}),
		);
		await refusedWith(adapter.start(request, () => {}).wait(), "the command never started: ENOSPC");
	});

	// Workspace.write refuses once a command has run, so every write lands before the walk that precedes a copy's first
	// command. If that refusal goes, a file written later would stay root's, and this test fails.
	it("takes no write once a command has run, so the walk before the first command covers every write", async () => {
		const docker = new FakeDocker();
		const adapter = await DockerAdapter.find(docker.options({ uid: 0, gid: 0 }));
		const workspace = await Workspace.open({
			recipe,
			adapter,
			writer: { trusted: true, by: "reviewer" },
			trustWriters: true,
		});
		try {
			await workspace.write([{ name: "a.txt", bytes: Buffer.from("a") }]);
			const running = workspace.run("true", { timeout: 10_000 });
			await until(() => docker.commands().length >= 1);
			const run = docker.commands()[0]!;
			run.process.say(`${run.args.at(-2)}\n`);
			run.process.close(0);
			await running;
			expect(docker.walked).toHaveLength(2);
			expect(docker.walked[1]).toBe(workspace.path);
			await expect(workspace.write([{ name: "b.txt", bytes: Buffer.from("b") }])).rejects.toThrow(
				new WorkspaceError("refused", "a workspace takes named files only before any command has run in it"),
			);
		} finally {
			await workspace.close();
		}
	});

	it("gives each directory away only after everything in it, so nothing is nobody's while the walk is inside", async () => {
		const copy = await mkdtemp(join(tmpdir(), "melian-walk-order-"));
		directories.push(copy);
		await mkdir(join(copy, "a", "b"), { recursive: true });
		await writeFile(join(copy, "a", "b", "file"), "f");
		await writeFile(join(copy, "top"), "t");
		const order: string[] = [];
		await giveAway(copy, 65_534, 65_534, async (path) => {
			order.push(path.slice(copy.length) || "/");
		});
		expect(order.indexOf("/a/b/file")).toBeLessThan(order.indexOf("/a/b"));
		expect(order.indexOf("/a/b")).toBeLessThan(order.indexOf("/a"));
		expect(order.indexOf("/a")).toBeLessThan(order.indexOf("/"));
		expect(order.indexOf("/top")).toBeLessThan(order.indexOf("/"));
		expect(order).toHaveLength(5);
		expect(order.at(-1)).toBe("/");
	});

	it("never follows a link, to a file or a directory outside the copy", async () => {
		const outside = await mkdtemp(join(tmpdir(), "melian-walk-outside-"));
		const copy = await mkdtemp(join(tmpdir(), "melian-walk-copy-"));
		directories.push(outside, copy);
		await writeFile(join(outside, "secret"), "s");
		await mkdir(join(outside, "dir"));
		await writeFile(join(outside, "dir", "inner"), "i");
		await mkdir(join(copy, "sub"));
		await writeFile(join(copy, "sub", "file"), "f");
		await symlink(join(outside, "secret"), join(copy, "file-link"));
		await symlink(join(outside, "dir"), join(copy, "sub", "dir-link"));
		await symlink("/nonexistent/target", join(copy, "dangling"));
		const uid = process.getuid?.() ?? 0;
		if (uid === 0) {
			await giveAway(copy, 65_534, 65_534);
			expect((await stat(join(copy, "sub", "file"))).uid).toBe(65_534);
			expect((await stat(join(outside, "secret"))).uid).toBe(0);
			expect((await stat(join(outside, "dir", "inner"))).uid).toBe(0);
		} else {
			// Not root, the walk can give the copy only to its own owner, so a directory it may not read stands in: a walk
			// that followed the link would read it and fail.
			await chmod(join(outside, "dir"), 0o000);
			try {
				await giveAway(copy, uid, process.getgid?.() ?? 0);
			} finally {
				await chmod(join(outside, "dir"), 0o700);
			}
		}
		expect(await readFile(join(copy, "sub", "file"), "utf8")).toBe("f");
	});
});

describe("what an earlier Melian left", () => {
	const asked = [
		"ps",
		"--all",
		"--no-trunc",
		"--filter",
		"label=melian.user=1000",
		"--format",
		'{{json .ID}} {{json (.Label "melian.owner")}}',
	];
	const [first, second] = ["a".repeat(64), "b".repeat(64)];
	const answered = async (stdout: string, code = 0) => {
		const docker = new FakeDocker();
		docker.answers.set(asked.join(" "), { code, stdout, stderr: "" });
		return { docker, adapter: await DockerAdapter.find(docker.options()) };
	};

	it("lists this user's containers with the owner each names, and removes one by Docker's ID", async () => {
		// Finding 72805b9a95c50b55: a label printed as it stands could hold a line that names another container.
		const forged = `x\n${second} dead`;
		const { docker, adapter } = await answered(`"${first}" ${JSON.stringify(forged)}\n"${second}" "some one"\n`);
		const left = await adapter.left();
		expect(left.map(({ owner }) => owner)).toEqual([forged, "some one"]);
		await left[0]!.end();
		expect(docker.calls.at(-1)).toEqual(["rm", "-f", first]);
	});

	it("takes a container already gone as ended, and rejects for one Docker did not remove", async () => {
		const { docker, adapter } = await answered(`"${first}" "one"\n"${second}" "two"\n`);
		docker.answers.set(`rm -f ${first}`, { code: 1, stdout: "", stderr: `Error: No such container: ${first}` });
		docker.answers.set(`rm -f ${second}`, { code: 1, stdout: "", stderr: "permission denied" });
		const left = await adapter.left();
		await left[0]!.end();
		await expect(left[1]!.end()).rejects.toThrow(`the container ${second} could not be removed`);
	});

	it.each([
		["Docker does not answer", "", 1, "Docker did not list its containers"],
		["a line holds no ID", '"short" "one"\n', 0, "Docker listed a container Melian cannot read"],
		["a line holds more before an ID", `x"${first}" "one"\n`, 0, "Docker listed a container Melian cannot read"],
		[
			"a line holds more after an owner",
			`"${first}" "one" "two"\n`,
			0,
			"Docker listed a container Melian cannot read",
		],
	])("rejects when %s, so nothing reads as ended", async (_, stdout, code, message) => {
		const { adapter } = await answered(stdout, code);
		await expect(adapter.left()).rejects.toThrow(message);
	});

	it("says its commands can outlive Melian", async () => {
		expect((await answered("")).adapter.outlives).toBe(true);
	});

	it("rejects with no client to ask", async () => {
		const adapter = await DockerAdapter.find({ ...new FakeDocker().options(), paths: ["/nonexistent/docker"] });
		await expect(adapter.left()).rejects.toThrow("there is no Docker client to ask");
	});

	it("names this process as each container's owner unless a test names another", async () => {
		const docker = new FakeDocker();
		const { owner: _, ...options } = docker.options();
		await (await DockerAdapter.find(options)).refusal(recipe);
		const label = docker.runs[0]!.args.find((each) => each.startsWith("melian.owner="));
		expect(Owner.parse(label!.slice("melian.owner=".length))).toMatchObject({ pid: process.pid });
	});
});
