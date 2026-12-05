import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolManifest } from "@melian-agent/core";
import { CacheLocation, ToolProvisioning } from "@melian-agent/pipeline";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRepository, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import { testTool, toolArchive } from "../../pipeline/test/fixtures/tool-archive.ts";
import type { Io } from "../src/commands.ts";
import { main } from "../src/main.ts";
import { stateDirectory } from "../src/repository.ts";
import { ToolInventory } from "../src/tools.ts";

let repo: string;
beforeEach(() => {
	repo = createRepository();
});
afterEach(() => {
	vi.restoreAllMocks();
	removeRepository(repo);
});

function output(): Io & { lines: string[]; errors: string[] } {
	const lines: string[] = [];
	const errors: string[] = [];
	return {
		cwd: repo,
		env: { GH_TOKEN: "test", XDG_CONFIG_HOME: join(repo, "config"), PI_CODING_AGENT_DIR: join(repo, "pi") },
		stdout: (text) => lines.push(text),
		stderr: (text) => errors.push(text),
		color: false,
		lines,
		errors,
	};
}

it("lists readiness without downloading, verifies fetched pins and repairs a mismatch", async () => {
	const script = "#!/bin/sh\nexit 0\n";
	const bytes = toolArchive([{ name: "enola", text: script }]);
	const { name, ...pin } = testTool(bytes);
	const download = vi.fn(async () => new Response(bytes));
	const provisioning = await ToolProvisioning.open(repo, {
		manifest: ToolManifest.parse(JSON.stringify({ format_version: 1, tools: { [name]: pin }, misses: [] })),
		root: join(repo, "cache"),
		platform: "darwin-arm64",
		env: {},
		fetch: download,
	});
	const inventory = await ToolInventory.open(repo, {}, provisioning);
	vi.spyOn(ToolInventory, "open").mockResolvedValue(inventory);
	const io = output();
	expect(await main(["tools"], io)).toBe(0);
	expect(io.lines.join("")).toContain("enola@0.0.1  darwin-arm64  not yet fetched");
	expect(download).not.toHaveBeenCalled();
	io.lines.length = 0;
	expect(await main(["tools", "fetch", "enola"], io)).toBe(0);
	const binary = io.lines.join("").trim();
	expect(await readFile(binary, "utf8")).toBe(script);
	expect(await inventory.render()).toContain("materialised and verified");
	io.lines.length = 0;
	expect(await main(["doctor"], io)).toBe(0);
	expect(io.lines.join("")).toMatch(/ok\s+tool enola\s+0\.0\.1; materialised and verified/);
	await writeFile(binary, "swapped");
	expect(await inventory.render()).toContain("manifest mismatch");
	expect(await main(["doctor"], io)).toBe(1);
	expect(io.lines.join("")).toMatch(/fail\s+tool enola\s+0\.0\.1; manifest mismatch/);
	expect(await main(["tools", "fetch", "enola"], io)).toBe(0);
	expect(download).toHaveBeenCalledTimes(2);
	expect(await inventory.render()).toContain("materialised and verified");
});

it.each([
	["no token, whatever the process holds", {}, undefined],
	["its own token", { GH_TOKEN: "fake-io-token" }, "Bearer fake-io-token"],
])("fetches a tool with the command environment's token: %s", async (_case, tokens, authorization) => {
	vi.stubEnv("GITHUB_TOKEN", "fake-process-token");
	vi.stubEnv("GH_TOKEN", "fake-process-token");
	try {
		const bytes = toolArchive([{ name: "enola", text: "#!/bin/sh\nexit 0\n" }]);
		const { name, ...pin } = testTool(bytes);
		const manifest = ToolManifest.parse(JSON.stringify({ format_version: 1, tools: { [name]: pin }, misses: [] }));
		const asked: (string | undefined)[] = [];
		const open = ToolProvisioning.open.bind(ToolProvisioning);
		vi.spyOn(ToolProvisioning, "open").mockImplementation((root, options) =>
			open(root, {
				...options,
				manifest,
				platform: "darwin-arm64",
				fetch: async (url, request) => {
					asked.push(request.headers?.authorization);
					if (url.startsWith("https://api.github.com/") && request.headers?.authorization === authorization)
						return url.endsWith("/tags/v0.0.1")
							? new Response(
									JSON.stringify({
										assets: [{ id: 42, browser_download_url: pin.platforms["darwin-arm64"]!.url }],
									}),
								)
							: new Response(new Uint8Array(bytes));
					if (
						url === pin.platforms["darwin-arm64"]!.url &&
						authorization === undefined &&
						request.headers === undefined
					)
						return new Response(new Uint8Array(bytes));
					return new Response("unexpected request", { status: 400 });
				},
			}),
		);
		const io = output();
		const env = {
			XDG_CONFIG_HOME: io.env.XDG_CONFIG_HOME,
			PI_CODING_AGENT_DIR: io.env.PI_CODING_AGENT_DIR,
			...tokens,
		};
		expect(await main(["tools", "fetch", "enola"], { ...io, env }), io.errors.join("")).toBe(0);
		expect(asked).toEqual(authorization === undefined ? [undefined] : [authorization, authorization]);
	} finally {
		vi.unstubAllEnvs();
	}
});

it("lists Melian's own manifest using the host's state directory", async () => {
	const io = output();
	io.env.MELIAN_STATE_DIR = join(repo, "host-state");
	const open = vi.spyOn(ToolProvisioning, "open");
	expect(await main(["tools"], io)).toBe(0);
	expect(open).toHaveBeenCalledWith(await realpath(repo), { root: await stateDirectory(repo, io.env), env: io.env });
	expect(await stateDirectory(repo, io.env)).toContain("host-state");
	expect(io.lines.join("")).toContain("enola@0.4.40");
	expect(io.lines.join("")).toContain("not yet fetched");
	expect(io.errors).toEqual([]);
});

it.each([[undefined], [join("host-state")]])(
	"opens the tool cache under the state directory the environment names: %s",
	async (state) => {
		const env = state === undefined ? {} : { MELIAN_STATE_DIR: join(repo, state) };
		const open = vi.spyOn(ToolProvisioning, "open");
		await ToolInventory.open(repo, env);
		expect(open).toHaveBeenCalledWith(await realpath(repo), { root: await stateDirectory(repo, env), env });
		const root = await stateDirectory(repo, env);
		expect(root.startsWith(join(await realpath(repo), state ?? ".git"))).toBe(true);
	},
);

it("reports doctor checks outside a git repository", async () => {
	await rm(join(repo, ".git"), { recursive: true });
	const io = output();
	expect(await main(["doctor"], io)).toBe(0);
	expect(io.lines.join("")).toContain("Melian needs Node ^22.22.2 || ^24.15.0 || >=26.0.0");
	expect(io.errors).toEqual([]);
});

it("fails doctor on a Node release outside the engines range", async () => {
	await rm(join(repo, ".git"), { recursive: true });
	const running = Object.getOwnPropertyDescriptor(process.versions, "node")!;
	Object.defineProperty(process.versions, "node", { ...running, value: "22.22.1" });
	try {
		const io = output();
		expect(await main(["doctor"], io)).toBe(1);
		expect(io.lines.join("")).toMatch(/^fail {2}node {8}22\.22\.1; Melian needs Node /m);
	} finally {
		Object.defineProperty(process.versions, "node", running);
	}
});

it.each([new Error("inventory unavailable"), "inventory unavailable"])(
	"reports inventory read failures in doctor: %s",
	async (failure) => {
		vi.spyOn(ToolInventory, "open").mockRejectedValue(failure);
		const io = output();
		expect(await main(["doctor"], io)).toBe(1);
		expect(io.lines.join("")).toMatch(/fail\s+tools\s+inventory unavailable/);
	},
);

it.each([new Error("pin unreadable"), "pin unreadable"])(
	"reports a failed readiness probe without fetching: %s",
	async (failure) => {
		const provisioning = await ToolProvisioning.open(repo, { root: join(repo, "cache") });
		const inventory = await ToolInventory.open(repo, {}, provisioning);
		vi.spyOn(provisioning.cache, "readiness").mockRejectedValue(failure);
		const fetch = vi.spyOn(provisioning, "binary");
		expect(await inventory.readiness()).toEqual([
			{
				name: "enola",
				version: "0.4.40",
				state: "unavailable",
				detail: "cannot check: pin unreadable",
			},
		]);
		expect(fetch).not.toHaveBeenCalled();
	},
);

it("reports a platform with no pin as unavailable, never as a mismatch", async () => {
	const provisioning = await ToolProvisioning.open(repo, { root: join(repo, "cache"), platform: "linux-s390x" });
	const inventory = await ToolInventory.open(repo, {}, provisioning);
	expect(await inventory.readiness()).toEqual([
		{
			name: "enola",
			version: "0.4.40",
			state: "unavailable",
			detail: "cannot check: enola has no pin for linux-s390x",
		},
	]);
});

it("warns in doctor about a tool it cannot check, and exits 0", async () => {
	const provisioning = await ToolProvisioning.open(repo, { root: join(repo, "cache"), platform: "linux-s390x" });
	vi.spyOn(ToolInventory, "open").mockResolvedValue(await ToolInventory.open(repo, {}, provisioning));
	const io = output();
	expect(await main(["doctor"], io)).toBe(0);
	expect(io.lines.join("")).toMatch(/warn\s+tool enola\s+0\.4\.40; cannot check: enola has no pin for linux-s390x/);
});

it("warns in doctor about a pin that is not fetched, and exits 0", async () => {
	const bytes = toolArchive([{ name: "enola", text: "#!/bin/sh\nexit 0\n" }]);
	const { name, ...pin } = testTool(bytes);
	const provisioning = await ToolProvisioning.open(repo, {
		manifest: ToolManifest.parse(JSON.stringify({ format_version: 1, tools: { [name]: pin }, misses: [] })),
		root: join(repo, "cache"),
		platform: "darwin-arm64",
		env: {},
		fetch: vi.fn(async () => new Response(bytes)),
	});
	vi.spyOn(ToolInventory, "open").mockResolvedValue(await ToolInventory.open(repo, {}, provisioning));
	const io = output();
	expect(await main(["doctor"], io)).toBe(0);
	expect(io.lines.join("")).toMatch(/warn\s+tool enola\s+0\.0\.1; not yet fetched/);
});

it.each([
	["tools", "fetch"],
	["tools", "fetch", "enola", "extra"],
	["tools", "other"],
])("refuses unreadable tool arguments %j", async (...args) => {
	const io = output();
	expect(await main(args, io)).toBe(64);
	expect(io.errors.join("")).toContain("tools takes no arguments or fetch <name>");
});

it("uses one clone-directory rule for tools and review storage", async () => {
	for (const env of [{}, { MELIAN_STATE_DIR: "relative-state" }, { MELIAN_STATE_DIR: join(repo, "host-state") }]) {
		expect(await stateDirectory(repo, env)).toBe((await CacheLocation.open(repo, env)).root);
	}
});

it("renders control characters in a missing tool name as visible text", async () => {
	const io = output();
	expect(await main(["tools", "fetch", "\u001b[2J\nforged"], io)).toBe(1);
	expect(io.errors.join("")).toContain("\\u001b[2J\\u000aforged");
	expect(io.errors.join("")).not.toContain("\u001b");
});

it("renders control characters in a fetched executable path as visible text", async () => {
	const bytes = toolArchive([{ name: "enola", text: "#!/bin/sh\nexit 0\n" }]);
	const { name, ...pin } = testTool(bytes);
	const io = output();
	io.env.MELIAN_STATE_DIR = join(repo, "cache\u001b]0;forged title\u0007");
	const provisioning = await ToolProvisioning.open(repo, {
		manifest: ToolManifest.parse(JSON.stringify({ format_version: 1, tools: { [name]: pin }, misses: [] })),
		root: await stateDirectory(repo, io.env),
		platform: "darwin-arm64",
		env: {},
		fetch: async () => new Response(bytes),
	});
	const inventory = await ToolInventory.open(repo, io.env, provisioning);
	vi.spyOn(ToolInventory, "open").mockResolvedValue(inventory);
	expect(await main(["tools", "fetch", "enola"], io)).toBe(0);
	expect(io.lines.join("")).toBe(
		`${(await inventory.fetch("enola")).replace("\u001b", "\\u001b").replace("\u0007", "\\u0007")}\n`,
	);
	expect(io.lines.join("")).not.toContain("\u001b");
	expect(io.lines.join("")).not.toContain("\u0007");
});
