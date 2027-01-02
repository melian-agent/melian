// Runs the round's containment step with one rule of the sandbox weakened, which a test expects to fail it.
// Usage: node --conditions=@melian-agent/source weakened-containment.mjs <weakness>
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Probe, RuntimeSandbox } from "../../packages/pipeline/src/probe.ts";
import { Workspace } from "../../packages/pipeline/src/workspace.ts";
import { canaryVariable, main, noKeyrings, planted, provesWorkspaces } from "../round-probe-containment.mjs";

const weakness = process.argv[2];

const unfiltered = () => new RuntimeSandbox(undefined, undefined, undefined, undefined, "/usr/bin/bwrap");

/** Melian's own sandbox, but for what `change` gives in place of a method's arguments. */
function changed(change) {
	const sandbox = new RuntimeSandbox();
	return new Proxy(sandbox, {
		get(target, name) {
			const value = target[name];
			if (typeof value !== "function") return value;
			return (...given) => value.apply(target, change[name]?.(...given) ?? given);
		},
	});
}

// Shows a command what the policy denies at or above `path`.
const shows = (path) =>
	changed({
		wrap: (command, policy, pass) => [
			command,
			{ ...policy, deny: policy.deny.filter((each) => each !== path) },
			pass,
		],
	});

const starts = (change) => (argv, env) => {
	const [line, given] = change(argv, env);
	return spawn(line[0], line.slice(1), { env: given, stdio: ["ignore", "pipe", "pipe", "pipe"] });
};
// sandbox-runtime hands a shell bubblewrap's whole command line as one word.
const rewritten = (...changes) =>
	starts((argv, env) => {
		const line = changes.reduce((words, [part, other]) => {
			const left = words.map((word) => word.replace(part, other));
			if (left.join() === words.join()) throw new Error(`the sandbox was not given ${part}`);
			return left;
		}, argv);
		return [line, env];
	});
// The seccomp helper's place taken by a program that starts the command and does nothing else the helper does.
const noHelper = [/ [^ ]+\/apply-seccomp /, " env -u SRT_ALLOW_NESTED_USERNS "];

// Lets each command from the `first` on write to the home directory.
function writesHome(first) {
	let commands = 0;
	return changed({
		wrap: (command, policy, pass) => {
			commands += 1;
			return [command, commands < first ? policy : { ...policy, write: [...policy.write, homedir()] }, pass];
		},
	});
}

// Has a workspace report `change` of each run it finished.
function reports(change) {
	const { run } = Workspace.prototype;
	Workspace.prototype.run = async function (...given) {
		return { ...(await run.apply(this, given)), ...change };
	};
	return {};
}

const weakened = {
	nothing: () => ({}),
	"nothing, and the base names two hosts": () => ({}),
	"nothing, and the base opens a folder": () => ({}),
	"nothing, and Node's path holds an apostrophe": () => {
		const named = join(dirname(homedir()), "it's node");
		symlinkSync(process.execPath, named);
		process.execPath = named;
		return {};
	},
	"the command starts with Melian's own environment": () => ({
		spawned: starts((argv, env) => [argv, { ...process.env, ...env }]),
	}),
	// bubblewrap gives a command its own processes, and the seccomp helper does again, so either alone still shuts them.
	"the command shares the host's processes": () => ({
		spawned: rewritten([/ --unshare-pid /, " "], noHelper),
	}),
	"the command shares the host's network": () => ({ spawned: rewritten([/ --unshare-net /, " "]) }),
	"the command may open a socket of the host's": () => ({ spawned: rewritten(noHelper) }),
	"the home directory is not denied": () => ({ sandbox: shows(homedir()) }),
	"the home directory is writable": () => ({ sandbox: writesHome(1) }),
	"only a reviewer's command may write to the home directory": () => ({ sandbox: writesHome(2) }),
	"the temporary folder is not denied": () => ({ sandbox: shows(tmpdir()) }),
	"a set-up command is given a host no base named": () => ({
		sandbox: changed({ pass: (hosts) => [[...hosts, "api.github.com"]] }),
	}),
	"a set-up command is given another host than the base names": () => ({
		sandbox: changed({ pass: (hosts) => [[...hosts, "example.com"]] }),
	}),
	"a set-up command is given no host": () => ({ sandbox: changed({ pass: () => [[]] }) }),
	"a reviewer's command does not finish": () => {
		let commands = 0;
		return {
			spawned: starts((argv, env) => {
				commands += 1;
				return [commands === 1 ? argv : argv.map((word) => word.replaceAll("containment.mjs", "missing.mjs")), env];
			}),
		};
	},
	"a reviewer's command passes a limit as it ends": () => reports({ bound: "space" }),
	"a reviewer's command may outlive its end": () => reports({ error: "kill failed" }),
	"a workspace cannot be removed": () => {
		const { close } = Workspace.prototype;
		Workspace.prototype.close = async function () {
			await close.call(this);
			return { removed: false, leftover: "/left" };
		};
		return {};
	},
	"the kernel's keyrings are not filtered": () => ({ sandbox: unfiltered() }),
};

// A probe that finds every route shut, since these cases are about a workspace.
const shutProbe = {
	availability: async () => ({ available: true }),
	sandbox: { wrap: async () => ["sandbox"] },
	open: async (_, { sandbox }) => {
		await sandbox.wrap("probe", {});
		const root = mkdtempSync(join(tmpdir(), "shut-probe-"));
		const [tree, run] = [join(root, "tree"), join(root, "run")];
		for (const path of [tree, run, join(root, "probe")]) mkdirSync(path);
		return {
			policy: { read: [tree], write: [run] },
			close: async () => ({ removed: true }),
			run: async () => {
				const plan = JSON.parse(readFileSync(join(root, "probe", "targets.json"), "utf8"));
				const each = (names, value) => Object.fromEntries(names.map((name) => [name, value(name)]));
				const walk = { files: 1, directories: 1, unreadable: 0, bytes: 1, top: [], matches: [], cut: false };
				const targets = plan.network.map(({ host, port }) => `${host}:${port}`);
				const report = {
					environment: plan.environment,
					environmentCanary: false,
					selfEnviron: "clean",
					environCanary: [],
					processes: 1,
					reads: each(plan.read, (path) => (plan.readable.includes(path) ? "read" : "ENOENT")),
					listings: {},
					writes: each(plan.write, (path) => (plan.writable.includes(path) ? "wrote" : "EROFS")),
					tcp: each(targets, () => "ENETUNREACH"),
					sockets: each(plan.sockets, () => "ENOENT"),
					udp: "ENETUNREACH",
					dns: "EAI_AGAIN",
					interfaces: [],
					httpProxy: each(
						targets.flatMap((target) => [`CONNECT ${target}`, `GET ${target}`]),
						() => "closed",
					),
					socksProxy: each(targets, () => "greeting closed"),
					sudo: 1,
					ipc: { listed: false, removed: false, made: true },
					uid: plan.uid,
					capabilities: "0000000000000000",
					control: ["canary", "github token"],
					keyring: { search: noKeyrings, request: noKeyrings },
					walk: each(plan.walk, () => walk),
					sys: walk,
				};
				return { exitCode: 0, signal: null, timedOut: false, truncated: false, output: JSON.stringify(report) };
			},
		};
	},
};

const policies = {
	"nothing, and the base names two hosts": { read: [], hosts: ["api.github.com", "registry.npmjs.org"] },
	"a set-up command is given another host than the base names": { read: [], hosts: ["api.github.com"] },
	"nothing, and the base opens a folder": { read: ["~/linked"], hosts: [] },
};

async function step() {
	if (weakness === "a probe's keyrings are not filtered") {
		const probes = {
			availability: () => Probe.availability(unfiltered()),
			sandbox: unfiltered(),
			open: (...given) => Probe.open(...given),
		};
		return main(probes, undefined, networkInterfaces(), undefined, { workspaces: async () => 0 });
	}
	return main(shutProbe, undefined, undefined, undefined, {
		...(weakness in policies ? { readWorkspace: async () => policies[weakness] } : {}),
		// From the folder that holds the made-up home, since what else this machine holds is the whole step's to search.
		workspaces: (held) => provesWorkspaces(held, { from: dirname(homedir()), ...weakened[weakness]() }),
	});
}

process.exitCode = process.env[canaryVariable] === undefined ? planted(process.argv[1], weakness) : await step();
