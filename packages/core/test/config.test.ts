import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
	Changeset,
	ConfigError,
	configLookup,
	defaultConfig,
	Lens,
	loadConfig,
	maxConfigBytes,
	OutsideRepositoryError,
	ReviewPlan,
	writesWriterTrust,
} from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	gitIn,
	isolatedGitEnv,
	lines,
	rejection as rejectionOf,
	removeDirectory,
	sourceFor,
	sourceKinds,
	temporaryDirectory,
	writeFiles,
} from "./fixtures/repo.ts";

let repo: string;

it("overrides thinking locally without replacing the committed route or its derivation rules", async () => {
	writeFiles(repo, {
		"melian.yaml": "models: { heavy: { model: faux/finder, thinking: high } }\n",
		"melian.local.yaml": "models: { heavy: { thinking: off } }\n",
	});
	const loaded = await loadConfig(repo, { kind: "worktree" }, ".");
	expect(loaded.config.models.heavy).toEqual({ model: "faux/finder", thinking: "off" });
	expect(loaded.routes.overridden).toEqual({});
	expect(loaded.routes.thinking).toEqual({ heavy: "melian.local.yaml" });
	gitIn(repo, "add", "melian.yaml");
	gitIn(repo, "commit", "--quiet", "-m", "policy");
	const committed = await loadConfig(repo, { kind: "revision", commit: "HEAD" }, ".");
	expect(committed.config.models.heavy).toEqual({ model: "faux/finder", thinking: "high" });
	expect(committed.routes.thinking).toEqual({ heavy: "melian.yaml" });
});

beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = temporaryDirectory();
	gitIn(repo, "init", "--quiet", "--initial-branch=main");
});

afterEach(() => {
	vi.unstubAllEnvs();
	removeDirectory(repo);
});

const rejection = (promise: Promise<unknown>) => rejectionOf(promise, ConfigError);

describe.each(sourceKinds)("loadConfig from the %s", (kind) => {
	const load = (path: string) => loadConfig(repo, sourceFor(repo, kind), path);

	it.each(["off", "minimal", "low", "medium", "high", "xhigh", "max"])(
		"loads the authority's thinking level %s beside a route",
		async (thinking) => {
			writeFiles(repo, { "melian.yaml": `models: { heavy: { model: faux/finder, thinking: ${thinking} } }\n` });
			const loaded = await load("src/index.ts");
			expect(loaded.config.models.heavy).toEqual({ model: "faux/finder", thinking });
			expect(loaded.routes.thinking).toEqual({ heavy: "melian.yaml" });
		},
	);

	it.each(["none", "HIGH", "true", "null", "1"])("refuses thinking: %s", async (thinking) => {
		writeFiles(repo, { "melian.yaml": `models: { heavy: { thinking: ${thinking} } }\n` });
		expect(await rejection(load("src/index.ts"))).toMatchObject({
			code: "invalidValue",
			key: "models.heavy.thinking",
		});
	});

	it("refuses thinking in a nested route", async () => {
		writeFiles(repo, { "src/melian.yaml": "models: { heavy: { thinking: high } }\n" });
		expect(await rejection(load("src/index.ts"))).toMatchObject({
			file: "src/melian.yaml",
			key: "models.heavy.thinking",
		});
	});

	it("returns the design's defaults when no melian.yaml exists", async () => {
		const loaded = await load("src/index.ts");
		expect(loaded).toEqual({
			config: defaultConfig,
			sources: [],
			routes: { committed: {}, overridden: {}, lensTiers: {}, retiered: {} },
			resolutionLayers: [],
			preferences: [],
		});
		expect(loaded.config.stages).toEqual({
			"pre-commit": "fast",
			"pre-push": "standard",
			"pull-request": "full",
			comment: "standard",
		});
		expect(loaded.config.static.enola).toEqual({ enabled: false, timeout: 300, severity: {} });
		expect(loaded.config.static.mutation).toEqual({ enabled: false, timeout: 7200, severity: {}, maxLines: 2000 });
		expect(loaded.config.resolution).toEqual({
			P0: "block",
			P1: "block",
			P2: "acknowledge",
			P3: "advisory",
			nit: "silent",
			preExisting: { P0: "advisory", P1: "advisory", P2: "advisory", P3: "advisory", nit: "advisory" },
		});
	});

	it("trusts writers by default and accepts false in the root policy", async () => {
		expect((await load("src/index.ts")).config.trust).toEqual({ writers: true });
		writeFiles(repo, { "melian.yaml": "trust: { writers: false }\n" });
		expect((await load("src/index.ts")).config.trust).toEqual({ writers: false });
	});

	it("refuses a non-boolean trust switch", async () => {
		writeFiles(repo, { "melian.yaml": "trust: { writers: yes }\n" });
		expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "trust.writers" });
	});

	it("refuses trust in a nested policy", async () => {
		writeFiles(repo, { "services/melian.yaml": "trust: { writers: false }\n" });
		const error = await rejection(load("services/api.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "trust", file: "services/melian.yaml" });
		expect(error.message).toContain("only a committed root melian.yaml");
	});

	it("lets a probe read the dependency install by default, and takes the root policy's list whole", async () => {
		expect((await load("src/index.ts")).config.probe).toEqual({ read: ["node_modules"], conditions: [], tools: [] });
		writeFiles(repo, { "melian.yaml": "probe: { read: [generated, dist/report.json] }\n" });
		expect((await load("src/index.ts")).config.probe).toEqual({
			read: ["generated", "dist/report.json"],
			conditions: [],
			tools: [],
		});
	});

	it("refuses a probe allowlist that is not a list of paths", async () => {
		writeFiles(repo, { "melian.yaml": "probe: { read: [3] }\n" });
		expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "probe.read.0" });
	});

	it("names no probe conditions by default, and takes the root policy's list beside the default allowlist", async () => {
		expect((await load("src/index.ts")).config.probe.conditions).toEqual([]);
		writeFiles(repo, { "melian.yaml": "probe: { conditions: ['@melian-agent/source', node-addons] }\n" });
		expect((await load("src/index.ts")).config.probe).toEqual({
			read: ["node_modules"],
			conditions: ["@melian-agent/source", "node-addons"],
			tools: [],
		});
	});

	it("names no probe tools by default, and takes the root policy's list beside the other probe keys", async () => {
		writeFiles(repo, { "melian.yaml": "probe: { tools: [enola, rg-2] }\n" });
		expect((await load("src/index.ts")).config.probe).toEqual({
			read: ["node_modules"],
			conditions: [],
			tools: ["enola", "rg-2"],
		});
	});

	it("takes eight probe tools, and refuses a ninth", async () => {
		const many = (count: number) => Array.from({ length: count }, (_, i) => `t${i}`).join(", ");
		writeFiles(repo, { "melian.yaml": `probe: { tools: [${many(8)}] }\n` });
		expect((await load("src/index.ts")).config.probe.tools).toHaveLength(8);
		writeFiles(repo, { "melian.yaml": `probe: { tools: [${many(9)}] }\n` });
		expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "probe.tools" });
	});

	it("takes a probe tool name of 64 characters, and refuses one of 65", async () => {
		const name = (length: number) => `t${"a".repeat(length - 1)}`;
		writeFiles(repo, { "melian.yaml": `probe: { tools: [ok, ${name(64)}] }\n` });
		expect((await load("src/index.ts")).config.probe.tools).toEqual(["ok", name(64)]);
		writeFiles(repo, { "melian.yaml": `probe: { tools: [ok, ${name(65)}] }\n` });
		expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "probe.tools.1" });
	});

	it.each([["Enola"], ["'-x'"], ["'1tool'"], ["'a b'"], ["''"], ["'a_b'"], ["'../x'"]])(
		"refuses the probe tool %s, which no manifest names",
		async (tool) => {
			writeFiles(repo, { "melian.yaml": `probe: { tools: [ok, ${tool}] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "probe.tools.1" });
		},
	);

	it.each([["node"], ["npm"], ["npx"], ["corepack"], ["git"]])(
		"refuses the probe tool %s, which the probe already resolves to its own",
		async (tool) => {
			writeFiles(repo, { "melian.yaml": `probe: { tools: [ok, ${tool}] }\n` });
			const error = await rejection(load("src/index.ts"));
			expect(error).toMatchObject({ code: "invalidValue", key: "probe.tools.1" });
			expect(error.message).toContain(`"${tool}"`);
		},
	);

	describe("workspace", () => {
		const digest = "a".repeat(64);
		const image = `docker.io/library/node@sha256:${digest}`;

		it("names no image and no prepare commands by default, and takes the root policy's recipe", async () => {
			expect((await load("src/index.ts")).config.workspace).toEqual({ prepare: [], read: [], hosts: [] });
			writeFiles(repo, {
				"melian.yaml": `workspace: { image: '${image}', prepare: ['npm ci --ignore-scripts'] }\n`,
			});
			expect((await load("src/index.ts")).config.workspace).toEqual({
				image,
				prepare: ["npm ci --ignore-scripts"],
				read: [],
				hosts: [],
			});
		});

		it.each([
			["a tag alone", "docker.io/library/node:26-slim"],
			["a tag beside no digest", "node:26"],
			["a short digest", `node@sha256:${"a".repeat(63)}`],
			["an upper-case digest", `node@sha256:${"A".repeat(64)}`],
			["a leading dash, which would read as a flag", `-node@sha256:${digest}`],
			["a space", `no de@sha256:${digest}`],
			["another algorithm", `node@sha512:${digest}`],
			["a digest followed by more text", `node@sha256:${digest}0`],
		])("refuses an image named by %s", async (_, named) => {
			writeFiles(repo, { "melian.yaml": `workspace: { image: '${named}' }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "workspace.image" });
		});

		it("takes eight prepare commands of 1000 characters, and refuses a ninth or a longer one", async () => {
			const command = "x".repeat(1000);
			const many = (count: number) => Array.from({ length: count }, () => `'${command}'`).join(", ");
			writeFiles(repo, { "melian.yaml": `workspace: { prepare: [${many(8)}] }\n` });
			expect((await load("src/index.ts")).config.workspace.prepare).toHaveLength(8);
			writeFiles(repo, { "melian.yaml": `workspace: { prepare: [${many(9)}] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({
				code: "invalidValue",
				key: "workspace.prepare",
			});
			writeFiles(repo, { "melian.yaml": `workspace: { prepare: [ok, '${command}x'] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({
				code: "invalidValue",
				key: "workspace.prepare.1",
			});
		});

		it("takes the directories a Linux workspace reads, absolute or under the home directory, and at most 32", async () => {
			writeFiles(repo, { "melian.yaml": "workspace: { read: ['~/.nvm/versions/node', /opt/tools] }\n" });
			expect((await load("src/index.ts")).config.workspace.read).toEqual(["~/.nvm/versions/node", "/opt/tools"]);
			const many = (count: number) => Array.from({ length: count }, (_, index) => `/opt/${index}`).join(", ");
			writeFiles(repo, { "melian.yaml": `workspace: { read: [${many(32)}] }\n` });
			expect((await load("src/index.ts")).config.workspace.read).toHaveLength(32);
			writeFiles(repo, { "melian.yaml": `workspace: { read: [/${"x".repeat(4095)}] }\n` });
			expect((await load("src/index.ts")).config.workspace.read).toEqual([`/${"x".repeat(4095)}`]);
			writeFiles(repo, { "melian.yaml": `workspace: { read: [${many(33)}] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "workspace.read" });
		});

		it.each([
			["a relative path", "node_modules"],
			["a bare tilde", "'~'"],
			["another user's home", "'~root/.ssh'"],
			["a newline", '"/opt\\nx"'],
			["a trailing newline", '"/opt/tools\\n"'],
			["a trailing carriage return", '"/opt/tools\\r"'],
			["a NUL", '"/opt\\0x"'],
			["a carriage return", '"/opt\\rx"'],
			["4097 characters", `/${"x".repeat(4096)}`],
		])("refuses a directory to read named by %s", async (_, named) => {
			writeFiles(repo, { "melian.yaml": `workspace: { read: [/opt, ${named}] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "workspace.read.1" });
		});

		const longest = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
		const hostsOf = async (hosts: string) => {
			writeFiles(repo, { "melian.yaml": `workspace: { hosts: [${hosts}] }\n` });
			return (await load("src/index.ts")).config.workspace.hosts;
		};

		it("names no host for prepare unless the base does, and takes at most 32 exact names", async () => {
			writeFiles(repo, { "melian.yaml": "workspace: { prepare: [npm ci] }\n" });
			expect((await load("src/index.ts")).config.workspace.hosts).toEqual([]);
			const names = [
				`a.${"b".repeat(63)}`,
				"registry.npmjs.org",
				"a.bc",
				"xn--bcher-kva.example",
				"1.2.nexus-3",
				"mylocalhost.io",
				longest,
			];
			expect(longest).toHaveLength(253);
			expect(await hostsOf(names.map((name) => `"${name}"`).join(", "))).toEqual(names);
			const many = (count: number) => Array.from({ length: count }, (_, index) => `h${index}.example`).join(", ");
			expect(await hostsOf(many(32))).toHaveLength(32);
			expect(await rejection(hostsOf(many(33)))).toMatchObject({ code: "invalidValue", key: "workspace.hosts" });
		});

		it.each([
			["every host", "*"],
			["a wildcard", "*.example.com"],
			["this machine", "localhost"],
			["this machine, with a full stop at the end", "localhost."],
			["a name under this machine's", "a.localhost"],
			["an address", "127.0.0.1"],
			["an address in short", "127.1"],
			["an address as one number", "2130706433"],
			["an address in hexadecimal", "0x7f.0.0.0x1"],
			["an IPv6 address", "[::1]"],
			["a capital letter", "Registry.npmjs.org"],
			["a full stop at the end", "registry.npmjs.org."],
			["a port", "registry.npmjs.org:443"],
			["a scheme", "https://registry.npmjs.org"],
			["a path", "registry.npmjs.org/x"],
			["a space", "registry.npmjs.org evil.example"],
			["a comma", "a.example,b.example"],
			["a newline", "a.example\\n"],
			["an empty label", "a..example"],
			["a hyphen at a label's start", "-a.example"],
			["a hyphen at a label's end", "a-.example"],
			["a last label of one letter", "a.b"],
			["a last label that starts with a digit", "a.1b"],
			["a label of 64 characters", `${"a".repeat(64)}.example`],
			["a last label of 64 characters", `a.${"b".repeat(64)}`],
			["a hyphen at the last label's end", "a.example-"],
			["254 characters", `${longest}d`],
			["one label", "nexus"],
			["nothing", ""],
		])("refuses a host for prepare named by %s", async (_, name) => {
			expect(await rejection(hostsOf(`ok.example, "${name}"`))).toMatchObject({
				code: "invalidValue",
				key: "workspace.hosts.1",
			});
		});

		it.each([
			["a newline", '"npm ci\\nrm -rf /"'],
			["a carriage return", '"npm ci\\rx"'],
			["an empty command", "''"],
		])("refuses a prepare command holding %s", async (_, command) => {
			writeFiles(repo, { "melian.yaml": `workspace: { prepare: [ok, ${command}] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({
				code: "invalidValue",
				key: "workspace.prepare.1",
			});
		});

		it("refuses a key the recipe does not have", async () => {
			writeFiles(repo, { "melian.yaml": "workspace: { network: true }\n" });
			expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "unknownKey", key: "workspace.network" });
		});

		it("refuses a recipe in a nested policy", async () => {
			writeFiles(repo, { "services/melian.yaml": `workspace: { image: '${image}' }\n` });
			expect(await rejection(load("services/api.ts"))).toMatchObject({
				code: "invalidValue",
				key: "workspace",
				file: "services/melian.yaml",
			});
		});
	});

	it("refuses probe tools in a nested policy", async () => {
		writeFiles(repo, { "services/melian.yaml": "probe: { tools: [enola] }\n" });
		expect(await rejection(load("services/api.ts"))).toMatchObject({
			code: "invalidValue",
			key: "probe",
			file: "services/melian.yaml",
		});
	});

	it("takes probe conditions at their count and length, and refuses one past either", async () => {
		const many = (count: number) => Array.from({ length: count }, (_, i) => `c${i}`).join(", ");
		writeFiles(repo, { "melian.yaml": `probe: { conditions: [${many(16)}, ${"a".repeat(100)}] }\n` });
		expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "probe.conditions" });
		writeFiles(repo, { "melian.yaml": `probe: { conditions: [${many(15)}, ${"a".repeat(100)}] }\n` });
		expect((await load("src/index.ts")).config.probe.conditions).toHaveLength(16);
		writeFiles(repo, { "melian.yaml": `probe: { conditions: [${"a".repeat(101)}] }\n` });
		expect(await rejection(load("src/index.ts"))).toMatchObject({ code: "invalidValue", key: "probe.conditions.0" });
	});

	it.each([["'-x'"], ["'--inspect'"], ["'a b'"], ["''"], ["'.source'"], ["'a=b'"]])(
		"refuses the probe condition %s, which Node would read as something else",
		async (condition) => {
			writeFiles(repo, { "melian.yaml": `probe: { conditions: [ok, ${condition}] }\n` });
			expect(await rejection(load("src/index.ts"))).toMatchObject({
				code: "invalidValue",
				key: "probe.conditions.1",
			});
		},
	);

	it("refuses probe conditions in a nested policy", async () => {
		writeFiles(repo, { "services/melian.yaml": "probe: { conditions: [dev] }\n" });
		expect(await rejection(load("services/api.ts"))).toMatchObject({
			code: "invalidValue",
			key: "probe",
			file: "services/melian.yaml",
		});
	});

	it("refuses a probe allowlist in a nested policy", async () => {
		writeFiles(repo, { "services/melian.yaml": "probe: { read: [secrets] }\n" });
		const error = await rejection(load("services/api.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "probe", file: "services/melian.yaml" });
		expect(error.message).toContain("only a committed root melian.yaml");
	});

	it("defaults the retirement window and merges root overrides", async () => {
		expect((await load("src/index.ts")).config.comparison.retirement).toEqual({ pullRequests: 10, recall: 0.75 });
		writeFiles(repo, { "melian.yaml": "comparison: { retirement: { recall: 0.9 } }\n" });
		expect((await load("src/index.ts")).config.comparison.retirement).toEqual({ pullRequests: 10, recall: 0.9 });
		writeFiles(repo, { "melian.yaml": "comparison: { retirement: { pullRequests: 12, recall: 0.8 } }\n" });
		expect((await load("src/index.ts")).config.comparison.retirement).toEqual({ pullRequests: 12, recall: 0.8 });
	});

	it.each([
		["pullRequests", "0"],
		["pullRequests", "1.5"],
		["pullRequests", "many"],
		["recall", "-0.01"],
		["recall", "1.01"],
		["recall", "high"],
	])("refuses retirement %s: %s", async (key, value) => {
		writeFiles(repo, { "melian.yaml": `comparison: { retirement: { ${key}: ${value} } }\n` });
		expect(await rejection(load("src/index.ts"))).toMatchObject({
			code: "invalidValue",
			key: `comparison.retirement.${key}`,
		});
	});

	it("refuses comparison policy in a nested file", async () => {
		writeFiles(repo, { "services/melian.yaml": "comparison: { retirement: { recall: 0.1 } }\n" });
		const error = await rejection(load("services/api.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "comparison", file: "services/melian.yaml" });
		expect(error.message).toContain("only a committed root melian.yaml");
	});

	it.each(["trust: {}", "comparison: {}", "comparison: { retirement: {} }"])(
		"keeps defaults for empty policy objects: %s",
		async (yaml) => {
			writeFiles(repo, { "melian.yaml": `${yaml}\n` });
			const { config } = await load("src/index.ts");
			expect(config.trust).toEqual({ writers: true });
			expect(config.comparison.retirement).toEqual({ pullRequests: 10, recall: 0.75 });
		},
	);

	it.each([0, 1])("accepts recall boundary %s and a one-pull-request window", async (recall) => {
		writeFiles(repo, { "melian.yaml": `comparison: { retirement: { pullRequests: 1, recall: ${recall} } }\n` });
		expect((await load("src/index.ts")).config.comparison.retirement).toEqual({ pullRequests: 1, recall });
	});

	it.each(["trust: { extra: true }", "comparison: { extra: true }", "comparison: { retirement: { extra: true } }"])(
		"refuses unknown keys in writer policy objects: %s",
		async (yaml) => {
			writeFiles(repo, { "melian.yaml": `${yaml}\n` });
			const error = await rejection(load("src/index.ts"));
			expect(error).toMatchObject({ code: "unknownKey", file: "melian.yaml" });
			expect(error.message).toContain("extra");
		},
	);

	it("defaults the walkthrough on and accepts each switch under publish.walkthrough", async () => {
		writeFiles(repo, {
			"melian.yaml": lines(
				"publish:",
				"  walkthrough:",
				"    enabled: false",
				"    collapsed: false",
				"    diagrams: false",
			),
		});
		const { config } = await load("src/index.ts");
		expect(defaultConfig.publish.walkthrough).toEqual({ enabled: true, collapsed: true, diagrams: true });
		expect(config.publish.walkthrough).toEqual({ enabled: false, collapsed: false, diagrams: false });
	});

	// The precedence example in docs/guidelines/core.md.
	describe("with a root file and a service file", () => {
		beforeEach(() => {
			writeFiles(repo, {
				"melian.yaml": lines(
					"resolution:",
					"  P2: block",
					"lenses:",
					"  security:",
					"    tier: medium",
					"    paths: [src/**]",
					"models:",
					"  heavy:",
					"    model: anthropic/opus",
					"    fallbacks: [openai/gpt]",
				),
				"services/payments/melian.yaml": lines(
					"resolution:",
					"  P3: block",
					"lenses:",
					"  security:",
					"    tier: heavy",
					"    paths: [api/**, /webhooks/**]",
					"models:",
					"  heavy:",
					"    model: anthropic/sonnet",
				),
			});
		});

		it("lets the nearest file win per key, merging objects and replacing arrays", async () => {
			const { config, sources } = await load("services/payments/api/charge.ts");

			expect(sources).toEqual(["services/payments/melian.yaml", "melian.yaml"]);
			expect(config.resolution).toEqual({
				...defaultConfig.resolution,
				P0: "block",
				P1: "block",
				P2: "block",
				P3: "block",
				nit: "silent",
			});
			expect(config.lenses).toEqual({
				security: { tier: "heavy", paths: ["services/payments/api/**", "services/payments/webhooks/**"] },
			});
			expect(config.models).toEqual({ heavy: { model: "anthropic/sonnet", fallbacks: ["openai/gpt"] } });
			expect(config.stages).toEqual(defaultConfig.stages);
		});

		it("applies only the root file outside the service", async () => {
			const { config, sources } = await load("docs/readme.md");

			expect(sources).toEqual(["melian.yaml"]);
			expect(config.resolution.P3).toBe("advisory");
			expect(config.lenses).toEqual({ security: { tier: "medium", paths: ["src/**"] } });
		});

		it("treats a directory path as the directory itself", async () => {
			const { sources } = await load(join(repo, "services/payments"));
			expect(sources).toHaveLength(2);
		});
	});

	it("anchors lens paths at their file, keeping negations and dropping a leading slash", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  security:", "    paths: [/src/**, '!src/generated/**']"),
			"services/melian.yaml": lines("lenses:", "  contracts:", "    paths: [/api/**, '!api/generated/**']"),
		});
		const { config } = await load("services/a.ts");
		expect(config.lenses).toEqual({
			security: { paths: ["src/**", "!src/generated/**"] },
			contracts: { paths: ["services/api/**", "!services/api/generated/**"] },
		});
	});

	it("layers a lens's level band end by end, and reads the severity that escalates a quick lens", async () => {
		writeFiles(repo, {
			"melian.yaml": lines(
				"lenses:",
				"  trust-boundary:",
				"    level: { floor: careful, ceiling: deep }",
				"triage:",
				"  escalateAt: P2",
			),
			"services/melian.yaml": lines("lenses:", "  trust-boundary:", "    level: { ceiling: careful }"),
		});
		const nested = (await load("services/a.ts")).config;
		expect(nested.lenses["trust-boundary"]).toEqual({ level: { floor: "careful", ceiling: "careful" } });
		expect(nested.triage).toEqual({ escalateAt: "P2" });
		const root = (await load("src/a.ts")).config;
		expect(root.lenses["trust-boundary"]).toEqual({ level: { floor: "careful", ceiling: "deep" } });
		expect(defaultConfig.triage).toEqual({ escalateAt: "P1" });
	});

	it("refuses triage in a nested melian.yaml, since a review reads it from the root alone", async () => {
		writeFiles(repo, { "services/melian.yaml": lines("triage:", "  escalateAt: P2") });
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "triage", file: "services/melian.yaml" });
		expect(error.message).toContain("only the root melian.yaml may set it");
	});

	it("reads the evidence budget as bytes, from a count or a size with a binary unit, defaulting to 1 GiB", async () => {
		expect(defaultConfig.evidence).toEqual({ budget: 1024 ** 3 });
		writeFiles(repo, { "melian.yaml": lines("evidence:", "  budget: 512MiB") });
		expect((await load("src/a.ts")).config.evidence).toEqual({ budget: 512 * 1024 ** 2 });
		writeFiles(repo, { "melian.yaml": lines("evidence:", "  budget: 2048") });
		expect((await load("src/a.ts")).config.evidence).toEqual({ budget: 2048 });
		writeFiles(repo, { "melian.yaml": lines("evidence:", "  budget: 2GB") });
		expect(await rejection(load("src/a.ts"))).toMatchObject({ code: "invalidValue" });
	});

	it("refuses an evidence budget in a nested melian.yaml, since evidence is the clone's", async () => {
		writeFiles(repo, { "services/melian.yaml": lines("evidence:", "  budget: 1KiB") });
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "evidence", file: "services/melian.yaml" });
	});

	it("reads the emoji switches from the root, defaulting to auto in the terminal and on in pull requests", async () => {
		expect(defaultConfig.output).toEqual({ emoji: "auto" });
		expect(defaultConfig.publish.emoji).toBe("on");
		writeFiles(repo, { "melian.yaml": lines("output:", "  emoji: off", "publish:", "  emoji: off") });
		const { config } = await load("services/a.ts");
		expect(config.output).toEqual({ emoji: "off" });
		expect(config.publish).toEqual({ ...defaultConfig.publish, emoji: "off" });
	});

	it("takes every word an emoji switch allows", async () => {
		for (const [output, publish] of [
			["auto", "on"],
			["on", "off"],
			["off", "on"],
		]) {
			writeFiles(repo, { "melian.yaml": lines("output:", `  emoji: ${output}`, "publish:", `  emoji: ${publish}`) });
			const { config } = await load(".");
			expect([config.output.emoji, config.publish.emoji]).toEqual([output, publish]);
		}
	});

	it("refuses an emoji switch that is not one of its words", async () => {
		writeFiles(repo, { "melian.yaml": lines("output:", "  emoji: yes") });
		expect(await rejection(load("."))).toMatchObject({ code: "invalidValue", file: "melian.yaml" });
		writeFiles(repo, { "melian.yaml": lines("publish:", "  emoji: auto") });
		expect(await rejection(load("."))).toMatchObject({ code: "invalidValue", file: "melian.yaml" });
	});

	it("refuses output in a nested melian.yaml, since a review reads it from the root alone", async () => {
		writeFiles(repo, { "services/melian.yaml": lines("output:", "  emoji: on") });
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "output", file: "services/melian.yaml" });
		expect(error.message).toContain("only the root melian.yaml may set it");
	});

	it("refuses publish.emoji in a nested melian.yaml, and leaves the walkthrough to it", async () => {
		writeFiles(repo, { "services/melian.yaml": lines("publish:", "  emoji: off") });
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "publish.emoji", file: "services/melian.yaml" });
		expect(error.message).toContain("only the committed root melian.yaml sets it");
		writeFiles(repo, { "services/melian.yaml": lines("publish:", "  walkthrough: { diagrams: false }") });
		expect((await load("services/a.ts")).config.publish.walkthrough.diagrams).toBe(false);
	});

	it("refuses a ceiling of skip, which would let triage switch a lens off past its floor", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  tests:", "    level: { ceiling: skip }") });
		const error = await rejection(load("."));
		expect(error).toMatchObject({ code: "invalidValue", key: "lenses.tests.level.ceiling" });
	});

	it("normalises lens paths in the root file the same way as in a nested one", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  security:", "    paths: [./src/**, 'lib/../api/**']"),
			"services/melian.yaml": lines("lenses:", "  contracts:", "    paths: [./api/**, '../shared/**']"),
		});
		const { config } = await load("services/a.ts");
		expect(config.lenses).toEqual({
			security: { paths: ["src/**", "api/**"] },
			contracts: { paths: ["services/api/**", "shared/**"] },
		});
	});

	it.each([
		["melian.yaml", "../outside/**"],
		["melian.yaml", "!../outside/**"],
		["services/melian.yaml", "../../outside/**"],
	])("rejects a lens path in %s that climbs out of the repository: %j", async (file, pattern) => {
		writeFiles(repo, { [file]: lines("lenses:", "  security:", `    paths: ['${pattern}']`) });
		expect(await rejection(load("services/a.ts"))).toMatchObject({
			code: "invalidValue",
			file,
			key: "lenses.security.paths",
		});
	});

	it.each([
		["lenses:", "  security:", "    paths: ['*.{ts,js}']", "lenses.security.paths"],
		[
			"guardrails:",
			"  forbidden-paths:",
			"    rules: { keys: { paths: ['[ab].pem'], message: m } }",
			"guardrails.forbidden-paths.rules.keys.paths",
		],
	])("refuses a brace or class in a glob, which would match nothing: %s %s", async (...rows) => {
		const key = rows.pop()!;
		writeFiles(repo, { "services/melian.yaml": lines(...rows) });
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "services/melian.yaml", key });
		expect(error.message).toMatch(/do not support braces or character classes/);
	});

	it("refuses a glob ending in a slash, suggesting the glob that matches the directory's files", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  security:", "    paths: [secrets/]") });
		const error = await rejection(load("a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "lenses.security.paths" });
		expect(error.message).toMatch(/matches no file; write secrets\/\*\*/);
	});

	it("compiles every glob when it reads the file, refusing one too long to run", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  security:", `    paths: ['${"a".repeat(2_001)}']`) });
		const error = await rejection(load("a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "lenses.security.paths" });
		expect(error.message).toMatch(/not a safe glob: the pattern compiles to more than 2000 steps/);
	});

	it("names a melian.yaml it cannot read", async () => {
		writeFiles(repo, { "melian.yaml/inside": "" });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "unreadable", file: "melian.yaml" });
	});

	it("refuses a symlinked melian.yaml rather than following it", async () => {
		writeFiles(repo, { "elsewhere.yaml": lines("knowledge:", "  writeBack: true") });
		symlinkSync("elsewhere.yaml", join(repo, "melian.yaml"));
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "symlink", file: "melian.yaml" });
	});

	it("ignores a melian.yaml beneath a symlinked directory", async () => {
		writeFiles(repo, { "real/melian.yaml": lines("knowledge:", "  writeBack: true") });
		symlinkSync("real", join(repo, "linked"));
		expect(await load("linked/a.ts")).toEqual({
			config: defaultConfig,
			sources: [],
			routes: { committed: {}, overridden: {}, lensTiers: {}, retiered: {} },
			resolutionLayers: [],
			preferences: [],
		});
	});

	it("refuses a melian.yaml over the size limit instead of truncating it", async () => {
		writeFiles(repo, { "melian.yaml": `# ${"x".repeat(maxConfigBytes)}\n` });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "tooLarge", file: "melian.yaml" });
	});

	it("reads each melian.yaml for the given paths as the lookup does, refusing one past the per-file limit", async () => {
		const atLimit = `#${"x".repeat(maxConfigBytes - 2)}\n`;
		writeFiles(repo, {
			"melian.yaml": lines("tiers:", "  fast: [guardrails]"),
			"pay/melian.yaml": atLimit,
			"other/melian.yaml": "# not on the path\n",
		});
		const texts = await configLookup(repo, sourceFor(repo, kind)).policyText(
			["pay/a.ts", "a.ts", "src/a.ts"],
			1024 * 1024,
		);
		expect(texts).toEqual([
			{ file: "melian.yaml", text: lines("tiers:", "  fast: [guardrails]") },
			{ file: "pay/melian.yaml", text: atLimit },
		]);
		writeFiles(repo, { "pay/melian.yaml": `${atLimit}#` });
		expect(
			await rejection(configLookup(repo, sourceFor(repo, kind)).policyText(["pay/a.ts"], 1024 * 1024)),
		).toMatchObject({ code: "tooLarge", file: "pay/melian.yaml" });
	});

	it("reads the policy files' text up to the total limit and refuses one byte past it", async () => {
		writeFiles(repo, { "melian.yaml": "# root\n", "pay/melian.yaml": "# pay\n" });
		const total = Buffer.byteLength("# root\n# pay\n");
		const read = (maxBytes: number) => configLookup(repo, sourceFor(repo, kind)).policyText(["pay/a.ts"], maxBytes);
		expect((await read(total)).map((text) => text.file)).toEqual(["melian.yaml", "pay/melian.yaml"]);
		expect(await rejection(read(total - 1))).toMatchObject({ code: "tooLarge", file: "pay/melian.yaml" });
	});

	it("replaces a tier's checks rather than appending to them", async () => {
		writeFiles(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		const { config } = await load("a.ts");
		expect(config.tiers).toEqual({ ...defaultConfig.tiers, fast: ["guardrails"] });
	});

	it("reads a rule alias as a list of the owner's other names, or as rules marked distinct", async () => {
		writeFiles(repo, {
			"melian.yaml": lines(
				"ruleAliases:",
				"  broken-caller: [unhandled-error]",
				"  null-dereference:",
				"    rules: [unhandled-error]",
				"    distinct: true",
			),
		});
		const { config } = await load("a.ts");
		expect(config.ruleAliases).toEqual({
			"broken-caller": ["unhandled-error"],
			"null-dereference": { rules: ["unhandled-error"], distinct: true },
		});
	});

	it("reads the checks a tier may skip, a nearer file's list replacing a farther one's", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("checks:", "  allowSkip: [static.tsc, static.biome]"),
			"services/melian.yaml": lines("checks:", "  allowSkip: [lens.contracts]"),
		});
		expect((await load("a.ts")).config.checks).toEqual({ allowSkip: ["static.tsc", "static.biome"] });
		expect((await load("services/a.ts")).config.checks).toEqual({ allowSkip: ["lens.contracts"] });
	});

	it("reads the mutation check's bound on changed lines, and refuses one below 1 or not a whole number", async () => {
		writeFiles(repo, { "melian.yaml": lines("static:", "  mutation: { enabled: true, maxLines: 1 }") });
		expect((await load("a.ts")).config.static.mutation).toEqual({
			enabled: true,
			timeout: 7200,
			severity: {},
			maxLines: 1,
		});
		for (const bound of ["0", "1.5", "many"]) {
			writeFiles(repo, { "melian.yaml": lines("static:", `  mutation: { maxLines: ${bound} }`) });
			expect(await rejection(load("a.ts"))).toMatchObject({ code: "invalidValue", key: "static.mutation.maxLines" });
		}
	});

	it("allows the mutation check two hours and every other tool one, and refuses a second past either", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("static:", "  mutation: { timeout: 7200 }", "  biome: { timeout: 3600 }"),
		});
		const { config } = await load("a.ts");
		expect([config.static.mutation.timeout, config.static.biome.timeout]).toEqual([7200, 3600]);
		writeFiles(repo, { "melian.yaml": lines("static:", "  mutation: { timeout: 7201 }") });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "invalidValue", key: "static.mutation.timeout" });
		writeFiles(repo, { "melian.yaml": lines("static:", "  biome: { timeout: 3601 }") });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "invalidValue", key: "static.biome.timeout" });
	});

	it("reads an empty file as contributing nothing", async () => {
		writeFiles(repo, { "melian.yaml": "" });
		const { config, sources } = await load("a.ts");
		expect(config).toEqual(defaultConfig);
		expect(sources).toEqual(["melian.yaml"]);
	});

	it.each([
		["tier: fast", "tier"],
		["resolution:\n  P4: block", "resolution.P4"],
		["lenses:\n  security:\n    enable: true", "lenses.security.enable"],
		["models:\n  heavy:\n    model: a\n    fallback: [b]", "models.heavy.fallback"],
	])("rejects an unknown key in %j, naming it and the file", async (yaml, key) => {
		writeFiles(repo, { "services/melian.yaml": yaml });
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({ code: "unknownKey", key, file: "services/melian.yaml" });
		expect(error.message).toContain(key);
		expect(error.message).toContain("services/melian.yaml");
	});

	it.each([
		["lenses:\n  __proto__:\n    tier: heavy", "lenses.__proto__"],
		["decisions:\n  thresholds:\n    __proto__:\n      drop: 0.1", "decisions.thresholds.__proto__"],
		["__proto__:\n  polluted: true", "__proto__"],
	])("rejects __proto__ as a key in %j", async (yaml, key) => {
		writeFiles(repo, { "melian.yaml": yaml });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "reservedKey", key });
	});

	it("looks up a lens named like an Object method as any other lens", async () => {
		const { config: defaults } = await load("a.ts");
		expect(defaults.lenses.toString).toBeUndefined();
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  constructor:", "    tier: heavy", "  toString:", "    enabled: false"),
		});
		const { config } = await load("a.ts");
		expect(config.lenses.constructor).toEqual({ tier: "heavy" });
		expect(config.lenses.toString).toEqual({ enabled: false });
		expect(config.stages.hasOwnProperty).toBeUndefined();
	});

	it("rejects a lens name past 128 characters, and accepts one of exactly 128", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", `  ${"a".repeat(128)}:`, "    tier: heavy") });
		expect(Object.keys((await load("a.ts")).config.lenses)).toEqual(["a".repeat(128)]);
		writeFiles(repo, { "melian.yaml": lines("lenses:", `  ${"a".repeat(129)}:`, "    tier: heavy") });
		await expect(load("a.ts")).rejects.toBeInstanceOf(ConfigError);
	});

	it("rejects a value outside its set, listing the allowed values", async () => {
		writeFiles(repo, { "melian.yaml": lines("resolution:", "  P0: blocker") });
		const error = await rejection(load("a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "resolution.P0" });
		expect(error.message).toContain("block, acknowledge, advisory, silent");
	});

	it.each([
		["tiers: [", "unclosed flow sequence"],
		["knowledge:\n  writeBack: true\nknowledge:\n  writeBack: false", "duplicate key"],
	])("rejects invalid YAML: %j (%s)", async (yaml) => {
		writeFiles(repo, { "melian.yaml": yaml });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "invalidYaml" });
	});

	it("rejects a YAML alias bomb as invalid YAML naming the file", async () => {
		const bomb = ["a: &a [x, x, x, x, x, x, x, x, x]"];
		for (const [name, previous] of ["ba", "cb", "dc", "ed", "fe", "gf"].map((pair) => [pair[0], pair[1]])) {
			bomb.push(`${name}: &${name} [${Array(9).fill(`*${previous}`).join(", ")}]`);
		}
		writeFiles(repo, { "melian.yaml": lines(...bomb) });
		expect(await rejection(load("a.ts"))).toMatchObject({ code: "invalidYaml", file: "melian.yaml" });
	});

	it("lets a nearer file restate one end of a threshold band", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("decisions:", "  thresholds:", "    real:", "      drop: 0.2", "      accept: 0.8"),
			"services/melian.yaml": lines("decisions:", "  thresholds:", "    real:", "      drop: 0.3"),
		});
		const { config } = await load("services/a.ts");
		expect(config.decisions.thresholds).toEqual({ real: { drop: 0.3, accept: 0.8 } });
	});

	it("rejects a threshold band whose merge drops above where it accepts, naming the nearer file", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("decisions:", "  thresholds:", "    real:", "      drop: 0.2", "      accept: 0.8"),
			"services/melian.yaml": lines("decisions:", "  thresholds:", "    real:", "      drop: 0.9"),
		});
		const error = await rejection(load("services/a.ts"));
		expect(error).toMatchObject({
			code: "invalidValue",
			key: "decisions.thresholds.real",
			file: "services/melian.yaml",
		});
		expect(error.message).toContain("drop must not exceed accept");
	});

	it("rejects a threshold band that no file completes", async () => {
		writeFiles(repo, { "melian.yaml": lines("decisions:", "  thresholds:", "    real:", "      drop: 0.2") });
		const error = await rejection(load("a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "decisions.thresholds.real.accept" });
	});

	it("refuses a path outside the repository", async () => {
		const error = await rejectionOf(load("../elsewhere/a.ts"), OutsideRepositoryError);
		expect(error).toMatchObject({ code: "outsideRepository", path: "../elsewhere/a.ts" });
	});

	it.each([".", "a.ts"])("refuses a repository root that does not exist, given %j", async (path) => {
		const missing = join(repo, "missing");
		const source = kind === "worktree" ? { kind } : { kind, commit: "HEAD" };
		expect(await rejection(loadConfig(missing, source, path))).toMatchObject({ code: "missingRoot", file: missing });
	});
});

describe("loadConfig from a revision", () => {
	beforeEach(() => {
		writeFiles(repo, { "melian.yaml": lines("resolution:", "  P2: block") });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "base policy");
		gitIn(repo, "checkout", "--quiet", "-b", "feature");
		writeFiles(repo, { "melian.yaml": lines("resolution:", "  P0: silent", "  P1: silent", "  P2: silent") });
		gitIn(repo, "commit", "--quiet", "-am", "the head relaxes its own review");
	});

	it("reads the base's policy for a pull request whose head rewrites it", async () => {
		const { revision } = await Changeset.resolve(repo, "main...feature");
		const { config } = await loadConfig(repo, { kind: "revision", commit: revision.base }, "src/a.ts");
		expect(config.resolution).toMatchObject({ P0: "block", P1: "block", P2: "block" });
	});

	it("is unaffected by the branch checked out or by uncommitted edits", async () => {
		const base = gitIn(repo, "rev-parse", "main");
		writeFiles(repo, { "melian.yaml": lines("tier: not even valid") });
		const { config } = await loadConfig(repo, { kind: "revision", commit: base }, "src/a.ts");
		expect(config.resolution.P2).toBe("block");
		await expect(loadConfig(repo, { kind: "worktree" }, "src/a.ts")).rejects.toBeInstanceOf(ConfigError);
	});

	it("names the commit in a message about one of its files", async () => {
		writeFiles(repo, { "melian.yaml": lines("tier: fast") });
		gitIn(repo, "commit", "--quiet", "-am", "bad key");
		const error = await rejection(loadConfig(repo, { kind: "revision", commit: "feature" }, "a.ts"));
		expect(error.file).toBe("melian.yaml");
		expect(error.message).toContain(`${gitIn(repo, "rev-parse", "feature").slice(0, 12)}:melian.yaml`);
	});

	it.each(["no-such-ref", "--output=x"])("refuses a commit that does not resolve: %j", async (commit) => {
		expect(await rejection(loadConfig(repo, { kind: "revision", commit }, "a.ts"))).toMatchObject({
			code: "unknownCommit",
		});
	});

	it("passes on git's own complaint rather than guessing it means no repository", async () => {
		writeFiles(repo, { ".git/config": lines("[core", "not valid") });
		const error = await rejection(loadConfig(repo, { kind: "revision", commit: "main" }, "a.ts"));
		expect(error.code).toBe("unreadable");
		expect(error.message).toMatch(/bad config/);
	});

	it("refuses a root that is not the top of a repository", async () => {
		writeFiles(repo, { "src/a.ts": "" });
		const error = await rejection(loadConfig(join(repo, "src"), { kind: "revision", commit: "HEAD" }, "a.ts"));
		expect(error.code).toBe("notARepository");
	});
});

describe("writesWriterTrust", () => {
	const commit = (files: Record<string, string>) => {
		writeFiles(repo, { "a.ts": "", ...files });
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "policy");
		return gitIn(repo, "rev-parse", "HEAD");
	};

	it.each([
		["writes trust.writers: true", { "melian.yaml": lines("trust:", "  writers: true") }, true],
		["writes trust.writers: false", { "melian.yaml": lines("trust:", "  writers: false") }, false],
		["leaves trust out", { "melian.yaml": lines("tiers:", "  fast: [guardrails]") }, false],
		["has no melian.yaml", {}, false],
		["sets it only in a nested melian.yaml", { "src/melian.yaml": lines("trust:", "  writers: true") }, false],
	])("reads %s as %s", async (_, files, expected) => {
		expect(defaultConfig.trust.writers).toBe(true);
		expect(await writesWriterTrust(repo, commit(files))).toBe(expected);
	});

	it("reads the commit it is given, not the worktree", async () => {
		const base = commit({ "melian.yaml": lines("trust:", "  writers: false") });
		writeFiles(repo, { "melian.yaml": lines("trust:", "  writers: true") });
		expect(await writesWriterTrust(repo, base)).toBe(false);
	});

	it("refuses a root melian.yaml it cannot parse", async () => {
		const base = commit({ "melian.yaml": lines("trust: [") });
		expect(await rejection(writesWriterTrust(repo, base))).toMatchObject({ file: "melian.yaml" });
	});

	it("refuses a commit that does not resolve", async () => {
		commit({});
		expect(await rejection(writesWriterTrust(repo, "no-such-ref"))).toMatchObject({ code: "unknownCommit" });
	});
});

describe("melian.local.yaml", () => {
	beforeEach(() => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: root/heavy", "    fallbacks: [root/fallback]"),
			"services/pay/melian.yaml": lines("models:", "  heavy:", "    model: service/heavy"),
		});
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "policy");
	});

	const commitLocalFile = () => {
		writeFiles(repo, { "melian.local.yaml": lines("resolution:", "  P0: silent") });
		gitIn(repo, "add", "--force", "melian.local.yaml");
		gitIn(repo, "commit", "--quiet", "-m", "the head supplies a local file");
	};

	it("applies from the working tree over every melian.yaml, a nested one included", async () => {
		writeFiles(repo, { "melian.local.yaml": lines("models:", "  heavy:", "    model: mine/heavy") });
		const { config, sources } = await loadConfig(repo, { kind: "worktree" }, "services/pay/a.ts");
		expect(config.models.heavy).toEqual({ model: "mine/heavy", fallbacks: ["root/fallback"] });
		expect(sources).toEqual(["melian.local.yaml", "services/pay/melian.yaml", "melian.yaml"]);
	});

	it("refuses comparison policy in clone preferences", async () => {
		writeFiles(repo, { "melian.local.yaml": "comparison: { retirement: { recall: 0.1 } }\n" });
		expect(await rejection(loadConfig(repo, { kind: "worktree" }, "src/index.ts"))).toMatchObject({
			code: "invalidValue",
			key: "comparison",
			file: "melian.local.yaml",
		});
	});

	it("refuses a workspace recipe in clone preferences", async () => {
		writeFiles(repo, { "melian.local.yaml": "workspace: { prepare: [npm ci] }\n" });
		expect(await rejection(loadConfig(repo, { kind: "worktree" }, "src/index.ts"))).toMatchObject({
			code: "invalidValue",
			key: "workspace",
			file: "melian.local.yaml",
		});
	});

	it("refuses trust in clone preferences", async () => {
		writeFiles(repo, { "melian.local.yaml": "trust: { writers: false }\n" });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "src/index.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "trust", file: "melian.local.yaml" });
		expect(error.message).toContain("only a committed root melian.yaml");
	});

	it("refuses a probe allowlist in clone preferences", async () => {
		writeFiles(repo, { "melian.local.yaml": "probe: { read: [secrets] }\n" });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "src/index.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "probe", file: "melian.local.yaml" });
		expect(error.message).toContain("only a committed root melian.yaml");
	});

	it("may set triage, which a nested melian.yaml may not", async () => {
		writeFiles(repo, { "melian.local.yaml": lines("triage:", "  escalateAt: P2") });
		const { config } = await loadConfig(repo, { kind: "worktree" }, "services/pay/a.ts");
		expect(config.triage).toEqual({ escalateAt: "P2" });
	});

	it("may set output.emoji, and refuses publish.emoji", async () => {
		writeFiles(repo, { "melian.local.yaml": lines("output:", "  emoji: on") });
		expect((await loadConfig(repo, { kind: "worktree" }, "a.ts")).config.output).toEqual({ emoji: "on" });
		writeFiles(repo, { "melian.local.yaml": lines("publish:", "  emoji: off") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", key: "publish.emoji", file: "melian.local.yaml" });
	});

	it("is never read from a revision, even one that commits it", async () => {
		commitLocalFile();
		const { config, sources } = await loadConfig(repo, { kind: "revision", commit: "HEAD" }, "a.ts");
		expect(config.resolution.P0).toBe("block");
		expect(sources).toEqual(["melian.yaml"]);
	});

	it("is a policy file, so a change that commits one is reviewed as policy", async () => {
		commitLocalFile();
		const { revision } = await Changeset.resolve(repo, "HEAD~1..HEAD");
		expect(revision.policyFiles).toEqual(["melian.local.yaml"]);
	});

	it("names itself in an error", async () => {
		writeFiles(repo, { "melian.local.yaml": lines("tier: fast") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "unknownKey", file: "melian.local.yaml" });
	});
});

describe("the user-level preference file", () => {
	let home: string;

	beforeEach(() => {
		home = temporaryDirectory();
		writeFiles(repo, {
			"melian.yaml": lines(
				"models:",
				"  heavy:",
				"    model: root/heavy",
				"    fallbacks: [root/fallback]",
				"    accept: [root/heavy, root/fallback]",
				"  medium:",
				"    model: root/medium",
				"  verifier:",
				"    accept: [root/verifier]",
				"    unavailable: fail",
				"    acceptOverridden: false",
			),
		});
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "policy");
	});

	afterEach(() => removeDirectory(home));

	const preferences = () => join(home, "config.yaml");
	const worktree = () => ({ kind: "worktree" as const, preferences: preferences() });

	it("refuses comparison policy in user preferences", async () => {
		writeFiles(home, { "config.yaml": "comparison: { retirement: { recall: 0.1 } }\n" });
		expect(await rejection(loadConfig(repo, worktree(), "src/index.ts"))).toMatchObject({
			code: "invalidValue",
			key: "comparison",
			file: preferences(),
		});
	});

	it("refuses trust in user preferences", async () => {
		writeFiles(home, { "config.yaml": "trust: { writers: false }\n" });
		expect(await rejection(loadConfig(repo, worktree(), "src/index.ts"))).toMatchObject({
			code: "invalidValue",
			key: "trust",
			file: preferences(),
		});
	});

	it("may set triage, which a nested melian.yaml may not", async () => {
		writeFiles(home, { "config.yaml": lines("triage:", "  escalateAt: P2") });
		const { config } = await loadConfig(repo, worktree(), "services/pay/a.ts");
		expect(config.triage).toEqual({ escalateAt: "P2" });
	});

	it("may set output.emoji, and refuses publish.emoji", async () => {
		writeFiles(home, { "config.yaml": lines("output:", "  emoji: off") });
		expect((await loadConfig(repo, worktree(), "a.ts")).config.output).toEqual({ emoji: "off" });
		writeFiles(home, { "config.yaml": lines("publish:", "  emoji: off") });
		expect(await rejection(loadConfig(repo, worktree(), "a.ts"))).toMatchObject({
			code: "invalidValue",
			key: "publish.emoji",
			file: preferences(),
		});
	});

	it("layers under melian.local.yaml and over every melian.yaml, its globs anchored at the root", async () => {
		writeFiles(home, {
			"config.yaml": lines(
				"models:",
				"  heavy:",
				"    model: user/heavy",
				"  medium:",
				"    model: user/medium",
				"lenses:",
				"  security: { paths: [src/**] }",
			),
		});
		writeFiles(repo, { "melian.local.yaml": lines("models:", "  medium:", "    model: clone/medium") });

		const { config, sources, routes } = await loadConfig(repo, worktree(), "a.ts");

		expect(config.models.heavy).toEqual({
			model: "user/heavy",
			fallbacks: ["root/fallback"],
			accept: ["root/heavy", "root/fallback"],
		});
		expect(config.models.medium).toEqual({ model: "clone/medium" });
		expect(config.lenses.security).toEqual({ paths: ["src/**"] });
		expect(sources).toEqual(["melian.local.yaml", preferences(), "melian.yaml"]);
		expect(routes.committed.heavy).toEqual({
			model: "root/heavy",
			fallbacks: ["root/fallback"],
			accept: ["root/heavy", "root/fallback"],
		});
		expect(routes.committed.medium).toEqual({ model: "root/medium" });
		expect(routes.overridden).toEqual({ heavy: preferences(), medium: "melian.local.yaml" });
	});

	it("lists each preference file it read, nearest first, with every value's dotted key", async () => {
		writeFiles(home, {
			"config.yaml": lines("models:", "  heavy:", "    model: user/heavy", "    fallbacks: [user/other]"),
		});
		writeFiles(repo, { "melian.local.yaml": lines("lenses:", "  security:", "    route: { model: clone/lens }") });

		const { preferences: read } = await loadConfig(repo, worktree(), "a.ts");

		expect(read).toEqual([
			{ file: "melian.local.yaml", keys: ["lenses.security.route.model"] },
			{ file: preferences(), keys: ["models.heavy.model", "models.heavy.fallbacks"] },
		]);
	});

	it("is never read for a revision", async () => {
		writeFiles(home, { "config.yaml": lines("models:", "  heavy:", "    model: user/heavy") });
		const source = { kind: "revision" as const, commit: "HEAD" };
		const { config, sources, routes } = await loadConfig(repo, source, "a.ts");
		expect(config.models.heavy?.model).toBe("root/heavy");
		expect(sources).toEqual(["melian.yaml"]);
		expect(routes.overridden).toEqual({});
		expect((await loadConfig(repo, source, "a.ts")).preferences).toEqual([]);
	});

	it.each([
		["accept", "accept: [user/heavy]"],
		["unavailable", "unavailable: derive"],
		["acceptOverridden", "acceptOverridden: true"],
	])("refuses %s, which only a committed melian.yaml sets", async (key, line) => {
		writeFiles(home, { "config.yaml": lines("models:", "  verifier:", `    ${line}`) });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: preferences(), key: `models.verifier.${key}` });
		expect(error.message).toContain("only a committed melian.yaml sets");
	});

	it("refuses route policy in a nested melian.yaml, which the plan would never read", async () => {
		writeFiles(repo, { "services/pay/melian.yaml": lines("models:", "  heavy:", "    acceptOverridden: false") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/pay/a.ts"));
		expect(error).toMatchObject({
			code: "invalidValue",
			file: "services/pay/melian.yaml",
			key: "models.heavy.acceptOverridden",
		});
		expect(error.message).toContain("only the root melian.yaml sets");
	});

	it("refuses a committed route that refuses overrides and accepts nothing", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  light:", "    acceptOverridden: false") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "models.light.acceptOverridden" });
		expect(error.message).toContain("set models.light.model or models.light.accept");
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  light:", "    accept: []", "    acceptOverridden: false"),
		});
		expect(await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"))).toMatchObject({ code: "invalidValue" });
	});

	it("refuses an empty accept, which would accept nothing and so refuse no override", async () => {
		const route = [
			"models:",
			"  heavy:",
			"    model: anthropic/claude-opus-5-5",
			"    accept: []",
			"    acceptOverridden: false",
		];
		writeFiles(repo, { "melian.yaml": lines(...route) });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "models.heavy.accept" });
		expect(error.message).toContain("lists no model");
	});

	it("refuses a committed route with fallbacks and no model or accept", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  heavy:", "    fallbacks: [openai/gpt]") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "models.heavy.model" });
	});

	it("accepts a preference file that restates only fallbacks under a committed route that names a model", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  heavy:", "    model: anthropic/sonnet") });
		writeFiles(home, { "config.yaml": lines("models:", "  heavy:", "    fallbacks: [user/fallback]") });
		const { config } = await loadConfig(repo, worktree(), "a.ts");
		expect(config.models.heavy).toEqual({ model: "anthropic/sonnet", fallbacks: ["user/fallback"] });
	});

	it("refuses a policy key in melian.local.yaml too", async () => {
		writeFiles(repo, { "melian.local.yaml": lines("models:", "  heavy:", "    acceptOverridden: true") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.local.yaml" });
	});

	it("names itself in an error, and is optional", async () => {
		expect((await loadConfig(repo, worktree(), "a.ts")).sources).toEqual(["melian.yaml"]);
		writeFiles(home, { "config.yaml": lines("tier: fast") });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "unknownKey", file: preferences() });
	});

	it("refuses a file over the size limit instead of truncating it", async () => {
		writeFiles(home, { "config.yaml": `# ${"x".repeat(maxConfigBytes)}\n` });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "tooLarge", file: preferences() });
	});

	it("refuses a path it cannot read as a file, naming it", async () => {
		mkdirSync(preferences());
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "unreadable", file: preferences() });
	});

	it("follows a symlinked file, as dotfiles are often linked", async () => {
		writeFiles(home, { "dotfiles/config.yaml": lines("models:", "  medium:", "    model: linked/medium") });
		symlinkSync(join(home, "dotfiles/config.yaml"), preferences());
		const { config, sources } = await loadConfig(repo, worktree(), "a.ts");
		expect(config.models.medium).toEqual({ model: "linked/medium" });
		expect(sources).toContain(preferences());
	});

	it("reports each lens tier the committed files set, and each lens a preference file moved", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  security: { tier: heavy }", "  contracts: { tier: medium }"),
			"services/melian.yaml": lines("lenses:", "  tests: { tier: light }"),
		});
		writeFiles(home, {
			"config.yaml": lines("lenses:", "  correctness: { tier: light }", "  contracts: { tier: light }"),
		});
		writeFiles(repo, { "melian.local.yaml": lines("lenses:", "  contracts: { tier: heavy }") });

		const { config, routes } = await loadConfig(repo, worktree(), "services/a.ts");

		expect(routes.lensTiers).toEqual({ security: "heavy", contracts: "medium", tests: "light" });
		// The per-clone file wins over the user's, and a lens it leaves alone keeps the user file as its mover.
		expect(routes.retiered).toEqual({ correctness: preferences(), contracts: "melian.local.yaml" });
		expect(config.lenses.contracts?.tier).toBe("heavy");
	});

	it("reports no retier where only the committed files set a lens's tier", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  security: { tier: heavy }") });
		const { routes } = await loadConfig(repo, worktree(), "a.ts");
		expect(routes).toMatchObject({ lensTiers: { security: "heavy" }, retiered: {} });
	});

	it("reports a retier where only a preference file sets a lens's tier", async () => {
		writeFiles(repo, { "melian.yaml": lines("tiers:", "  fast: [guardrails]") });
		writeFiles(home, { "config.yaml": lines("lenses:", "  correctness: { tier: light }") });
		const { routes } = await loadConfig(repo, worktree(), "a.ts");
		expect(routes).toMatchObject({ lensTiers: {}, retiered: { correctness: preferences() } });
	});

	it("records a preference file that changes only fallbacks as the route's override", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  heavy:", "    model: anthropic/sonnet") });
		writeFiles(home, { "config.yaml": lines("models:", "  heavy:", "    fallbacks: [user/fallback]") });
		const { config, routes } = await loadConfig(repo, worktree(), "a.ts");
		expect(config.models.heavy?.fallbacks).toEqual(["user/fallback"]);
		expect(routes.overridden).toEqual({ heavy: preferences() });
	});
});

describe("this repository's own mutation budget", () => {
	// The cold run measured 2,489 s for 1,678 lines. A cold run must stay under 40 minutes with a fifth to spare.
	const secondsPerLine = 2489 / 1678;
	const aim = 40 * 60;

	it("keeps a cold run at the measured rate under the aim, with a fifth to spare", async () => {
		writeFiles(repo, { "melian.yaml": readFileSync(new URL("../../../melian.yaml", import.meta.url), "utf8") });
		const { maxLines } = (await loadConfig(repo, sourceFor(repo, "worktree"), "src/a.ts")).config.static.mutation;
		expect(maxLines).toBe(1250);
		expect(maxLines * secondsPerLine).toBeLessThanOrEqual(aim * 0.8);
		// The budget is the largest multiple of 50 that leaves the spare.
		expect((maxLines + 50) * secondsPerLine).toBeGreaterThan(aim * 0.8);
	});
});

describe.each(sourceKinds)("resolution per check and rule, from the %s", (kind) => {
	// Commits the working tree first when the source is a revision, so call it after writing the files.
	const source = () => sourceFor(repo, kind);

	it("keeps each file's own resolution, nearest first, and skips a file that writes none", async () => {
		writeFiles(repo, {
			"melian.yaml": lines(
				"resolution:",
				"  P2: acknowledge",
				"  checks:",
				"    lens.cleanup: { ceiling: advisory }",
			),
			"services/melian.yaml": lines("knowledge:", "  writeBack: false"),
			"services/payments/melian.yaml": lines("resolution:", "  P1: block"),
		});
		const { resolutionLayers, sources } = await loadConfig(repo, source(), "services/payments/src/log.ts");
		expect(sources).toEqual(["services/payments/melian.yaml", "services/melian.yaml", "melian.yaml"]);
		expect(resolutionLayers).toEqual([
			{ file: "services/payments/melian.yaml", resolution: { P1: "block" } },
			{
				file: "melian.yaml",
				resolution: { P2: "acknowledge", checks: { "lens.cleanup": { ceiling: "advisory" } } },
			},
		]);
	});

	it("merges the table and the preExisting cap key by key, and never merges checks", async () => {
		writeFiles(repo, {
			"melian.yaml": lines(
				"resolution:",
				"  P3: silent",
				"  preExisting: { P0: acknowledge, P1: acknowledge }",
				"  checks:",
				"    lens.cleanup: { ceiling: advisory }",
			),
			"services/melian.yaml": lines(
				"resolution:",
				"  P2: block",
				"  preExisting: { P1: advisory }",
				"  checks:",
				"    static.biome: { P2: advisory }",
			),
		});
		const { config } = await loadConfig(repo, source(), "services/a.ts");
		expect(config.resolution).toEqual({
			P0: "block",
			P1: "block",
			P2: "block",
			P3: "silent",
			nit: "silent",
			preExisting: { P0: "acknowledge", P1: "advisory", P2: "advisory", P3: "advisory", nit: "advisory" },
		});
	});

	it("refuses a preExisting cap of block or silent", async () => {
		for (const cap of ["block", "silent"]) {
			writeFiles(repo, { "melian.yaml": lines("resolution:", `  preExisting: { P0: ${cap} }`) });
			const error = await rejection(loadConfig(repo, source(), "a.ts"));
			expect(error).toMatchObject({ code: "invalidValue", key: "resolution.preExisting.P0" });
			expect(error.message).toContain("must be one of advisory, acknowledge");
		}
	});

	it("takes lens, static, and guardrails checks, and refuses any other name", async () => {
		const checks = (...entries: string[]) =>
			lines("resolution:", "  checks:", ...entries.map((each) => `    ${each}`));
		writeFiles(repo, {
			"melian.yaml": checks(
				"lens.cleanup: { ceiling: advisory }",
				"static.biome: { rules: { biome/suspicious/noExplicitAny: { P2: advisory } } }",
				"guardrails: { rules: { guardrail/forbidden-patterns/focused-test: { ceiling: acknowledge } } }",
			),
		});
		expect((await loadConfig(repo, source(), "a.ts")).resolutionLayers).toHaveLength(1);
		for (const name of ["cleanup", "lens", "statics.biome", "guardrail"]) {
			writeFiles(repo, { "melian.yaml": checks(`${name}: { ceiling: advisory }`) });
			const error = await rejection(loadConfig(repo, source(), "a.ts"));
			expect(error).toMatchObject({ code: "invalidValue", key: `resolution.checks.${name}`, file: "melian.yaml" });
			expect(error.message).toContain("lens.<name>, static.<tool>, or guardrails");
		}
	});

	it("refuses a rule under guardrails that names no guardrail, and takes any rule name under a lens", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("resolution:", "  checks:", "    guardrails: { rules: { focused-test: { P2: block } } }"),
		});
		expect(await rejection(loadConfig(repo, source(), "a.ts"))).toMatchObject({
			code: "invalidValue",
			key: "resolution.checks.guardrails.rules.focused-test",
		});
		for (const key of [
			"guardrail/forbiden-patterns",
			"guardrail/forbiden-patterns/focused-test",
			"guardrails/forbidden-patterns",
			"guardrail",
		]) {
			writeFiles(repo, {
				"melian.yaml": lines("resolution:", "  checks:", `    guardrails: { rules: { ${key}: { P2: block } } }`),
			});
			const error = await rejection(loadConfig(repo, source(), "a.ts"));
			expect(error).toMatchObject({ code: "invalidValue", key: `resolution.checks.guardrails.rules.${key}` });
			expect(error.message).toContain("forbidden-paths, required-files, forbidden-patterns, policy-change-review");
		}
		for (const name of ["forbidden-paths", "required-files", "forbidden-patterns", "policy-change-review"]) {
			const rules = `{ guardrail/${name}: { P2: block }, guardrail/${name}/any-rule: { ceiling: advisory } }`;
			writeFiles(repo, { "melian.yaml": lines("resolution:", "  checks:", `    guardrails: { rules: ${rules} }`) });
			expect((await loadConfig(repo, source(), "a.ts")).resolutionLayers).toHaveLength(1);
		}
		writeFiles(repo, {
			"melian.yaml": lines("resolution:", "  checks:", "    lens.tests: { rules: { focused-test: { P2: block } } }"),
		});
		expect((await loadConfig(repo, source(), "a.ts")).resolutionLayers).toHaveLength(1);
	});

	it("refuses rules inside a rule entry, and a value that is no resolution", async () => {
		const nested = "    lens.tests: { rules: { vacuous: { rules: {} } } }";
		writeFiles(repo, { "melian.yaml": lines("resolution:", "  checks:", nested) });
		expect(await rejection(loadConfig(repo, source(), "a.ts"))).toMatchObject({
			code: "unknownKey",
			key: "resolution.checks.lens.tests.rules.vacuous.rules",
		});
		writeFiles(repo, { "melian.yaml": lines("resolution:", "  checks:", "    lens.tests: { ceiling: never }") });
		expect(await rejection(loadConfig(repo, source(), "a.ts"))).toMatchObject({
			code: "invalidValue",
			key: "resolution.checks.lens.tests.ceiling",
		});
	});

	it("gives policy-change-review the layers of the directory that judges the path", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("resolution:", "  P2: acknowledge"),
			"services/melian.yaml": lines("resolution:", "  P2: silent"),
		});
		const lookup = configLookup(repo, source());
		const files = async (path: string) =>
			(await lookup.policyReview(path)).resolutionLayers.map((layer) => layer.file);
		expect(await files("services/melian.yaml")).toEqual(["melian.yaml"]);
		expect(await files("melian.yaml")).toEqual(["melian.yaml"]);
		expect(await files("services/AGENTS.md")).toEqual(["services/melian.yaml", "melian.yaml"]);
		expect((await lookup.policyReview("services/melian.yaml")).config.resolution.P2).toBe("acknowledge");
	});
});

describe("a preference file's resolution", () => {
	it("comes first on the walk, from the working tree only", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("resolution:", "  P2: acknowledge"),
			"services/melian.yaml": lines("resolution:", "  P1: block"),
			"melian.local.yaml": lines("resolution:", "  nit: advisory"),
		});
		const { resolutionLayers } = await loadConfig(repo, { kind: "worktree" }, "services/a.ts");
		expect(resolutionLayers.map((layer) => layer.file)).toEqual([
			"melian.local.yaml",
			"services/melian.yaml",
			"melian.yaml",
		]);
		expect(resolutionLayers[0]!.resolution).toEqual({ nit: "advisory" });
		gitIn(repo, "add", "--all", "--force");
		gitIn(repo, "commit", "--quiet", "-m", "the head supplies a local file");
		const revision = { kind: "revision", commit: gitIn(repo, "rev-parse", "HEAD") } as const;
		expect((await loadConfig(repo, revision, "services/a.ts")).resolutionLayers.map((layer) => layer.file)).toEqual([
			"services/melian.yaml",
			"melian.yaml",
		]);
	});
});

describe("a verifier override of the same family", () => {
	it.each([true, false])("retains committed acceptance under a Codex override: %s", async (accepted) => {
		const terra = "openai-codex/gpt-5.6-terra";
		writeFiles(repo, {
			"melian.yaml": lines(
				"models:",
				"  heavy: { model: openai-codex/gpt-6.1-sol }",
				`  verifier: { model: anthropic/claude-sonnet-5-5, accept: [anthropic/claude-sonnet-5-5${accepted ? `, ${terra}` : ""}] }`,
			),
			"melian.local.yaml": `models: { verifier: { model: ${terra}, fallbacks: [] } }\n`,
		});
		const loaded = await loadConfig(repo, { kind: "worktree" }, ".");
		const plan = ReviewPlan.resolve({
			...loaded,
			catalog: ["gpt-6.1-sol", "gpt-5.6-terra"].map((id) => ({
				provider: "openai-codex",
				id,
				name: `GPT ${id}`,
				contextWindow: 200000,
				reasoning: true,
				cost: { input: 2, output: 10 },
			})),
			credentials: { "openai-codex": "Pi login" },
			lenses: await Lens.load(repo, { kind: "worktree" }, []),
			checks: ["lens.correctness"],
		});
		expect(plan.verifierLineage(terra)?.outside).toBe(!accepted);
		// Another model of the finder's family is no longer a note: only the finder's own model is.
		expect(plan.lines().filter(({ text }) => text.includes("own model"))).toEqual([]);
	});
});

describe("a lens route", () => {
	let home: string;

	beforeEach(() => {
		home = temporaryDirectory();
	});

	afterEach(() => removeDirectory(home));

	const preferences = () => join(home, "config.yaml");
	const worktree = () => ({ kind: "worktree" as const, preferences: preferences() });

	it("takes a tier route's keys in the root melian.yaml, and records the committed route", async () => {
		writeFiles(repo, {
			"melian.yaml": lines(
				"lenses:",
				"  design:",
				"    route:",
				"      model: openai-codex/gpt-5.6-sol",
				"      thinking: high",
				"      fallbacks: [anthropic/claude-opus-5-5]",
				"      accept: [openai-codex/gpt-5.6-sol, anthropic/claude-opus-5-5]",
				"      unavailable: fail",
				"      acceptOverridden: false",
			),
		});
		const route = {
			model: "openai-codex/gpt-5.6-sol",
			thinking: "high",
			fallbacks: ["anthropic/claude-opus-5-5"],
			accept: ["openai-codex/gpt-5.6-sol", "anthropic/claude-opus-5-5"],
			unavailable: "fail",
			acceptOverridden: false,
		};
		const { config, routes } = await loadConfig(repo, worktree(), "a.ts");
		expect(config.lenses.design).toEqual({ route });
		expect(routes).toEqual({
			committed: {},
			overridden: {},
			lensTiers: {},
			retiered: {},
			lensRoutes: { design: route },
			lensRouteThinking: { design: "melian.yaml" },
		});
	});

	it("records the nearest preference file that changes a route's model or fallbacks, and its thinking apart", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  design:", "    route: { model: root/model, thinking: high }"),
			"melian.local.yaml": lines("lenses:", "  design:", "    route: { fallbacks: [clone/fallback] }"),
		});
		writeFiles(home, {
			"config.yaml": lines(
				"lenses:",
				"  design:",
				"    route: { model: user/model, thinking: low }",
				"  tests:",
				"    route: { model: user/tests }",
			),
		});
		const { config, routes } = await loadConfig(repo, worktree(), "a.ts");
		expect(config.lenses.design?.route).toEqual({
			model: "user/model",
			thinking: "low",
			fallbacks: ["clone/fallback"],
		});
		expect(routes.lensRoutes).toEqual({ design: { model: "root/model", thinking: "high" } });
		expect(routes.lensRouteBy).toEqual({ design: "melian.local.yaml", tests: preferences() });
		expect(routes.lensRouteThinking).toEqual({ design: preferences() });
	});

	it("records no lens route lineage when no file routes a lens", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  design: { tier: heavy }") });
		const { routes } = await loadConfig(repo, worktree(), "a.ts");
		expect(routes).toEqual({ committed: {}, overridden: {}, lensTiers: { design: "heavy" }, retiered: {} });
	});

	it.each([
		["accept", "accept: [user/model]"],
		["unavailable", "unavailable: derive"],
		["acceptOverridden", "acceptOverridden: true"],
	])("refuses %s in a preference file", async (key, entry) => {
		writeFiles(home, { "config.yaml": lines("lenses:", "  design:", `    route: { model: user/model, ${entry} }`) });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: preferences(), key: `lenses.design.route.${key}` });
		expect(error.message).toContain("only a committed melian.yaml sets");
	});

	it.each([
		["model", "model: nested/model"],
		["thinking", "thinking: low"],
		["fallbacks", "fallbacks: [nested/model]"],
	])("refuses %s in a nested melian.yaml, which no review would read", async (key, entry) => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  design:", "    route: { model: root/model }"),
			"services/melian.yaml": lines("lenses:", "  design:", `    route: { ${entry} }`),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/a.ts"));
		expect(error).toMatchObject({
			code: "invalidValue",
			file: "services/melian.yaml",
			key: `lenses.design.route.${key}`,
		});
		expect(error.message).toContain("only the root melian.yaml sets");
	});

	it("refuses an empty route in a nested melian.yaml", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  design:", "    route: { model: root/model }"),
			"services/melian.yaml": lines("lenses:", "  design:", "    route: {}"),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "services/melian.yaml", key: "lenses.design.route" });
	});

	it.each([
		["thinking", "thinking: high"],
		["fallbacks", "fallbacks: [root/model]"],
	])("refuses a route that sets only %s, naming the file", async (_, entry) => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  design:", `    route: { ${entry} }`) });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "lenses.design.route.model" });
		expect(error.message).toContain("names no model and no accept");
	});

	it("refuses a preference route that sets only thinking where no committed file routes the lens", async () => {
		writeFiles(home, { "config.yaml": lines("lenses:", "  design:", "    route: { thinking: high }") });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: preferences(), key: "lenses.design.route.model" });
	});

	it("refuses a committed route that names no model, though a preference file names one", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  design:", "    route: { thinking: high }") });
		writeFiles(home, { "config.yaml": lines("lenses:", "  design:", "    route: { model: user/model }") });
		const error = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "lenses.design.route.model" });
	});

	it("accepts a route that names only an accept", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  design:", "    route: { accept: [root/model] }") });
		const { config } = await loadConfig(repo, worktree(), "a.ts");
		expect(config.lenses.design?.route).toEqual({ accept: ["root/model"] });
	});

	it("applies a tier route's checks: an empty accept, and a refusal that accepts nothing", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  design:", "    route: { model: root/model, accept: [] }"),
		});
		const empty = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(empty).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "lenses.design.route.accept" });
		expect(empty.message).toContain("lists no model");
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  design:", "    route: { acceptOverridden: false }"),
		});
		const refusal = await rejection(loadConfig(repo, worktree(), "a.ts"));
		expect(refusal).toMatchObject({
			code: "invalidValue",
			file: "melian.yaml",
			key: "lenses.design.route.acceptOverridden",
		});
	});
});

describe("a route error beside a nearer file", () => {
	const local = (text: string[]) => writeFiles(repo, { "melian.local.yaml": lines(...text) });

	it("names the file that set a tier's fallbacks with no model, past a nearer file that routes another tier", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  heavy:", "    fallbacks: [openai/gpt]") });
		for (const nearer of [
			["models:", "  light:", "    model: clone/light"],
			["triage:", "  escalateAt: P2"],
		]) {
			local(nearer);
			const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
			expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "models.heavy.model" });
			expect(error.message).toContain(`"models.heavy.fallbacks" has no model to follow`);
		}
	});

	it("names the root that set a lens route with no model, past a nested file that sets none", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  design:", "    route: { thinking: high }") });
		for (const nested of [
			["tiers:", "  fast: [guardrails]"],
			["lenses:", "  tests: { tier: heavy }"],
		]) {
			writeFiles(repo, { "services/melian.yaml": lines(...nested) });
			const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/a.ts"));
			expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "lenses.design.route.model" });
		}
	});

	it("names the preference file that set a lens route with no model, past a nearer one that sets none", async () => {
		const home = temporaryDirectory();
		try {
			const user = join(home, "config.yaml");
			writeFiles(home, { "config.yaml": lines("lenses:", "  design:", "    route: { thinking: high }") });
			for (const nearer of [
				["models:", "  light:", "    model: clone/light"],
				["lenses:", "  tests: { tier: heavy }"],
			]) {
				local(nearer);
				const error = await rejection(loadConfig(repo, { kind: "worktree", preferences: user }, "a.ts"));
				expect(error).toMatchObject({ code: "invalidValue", file: user, key: "lenses.design.route.model" });
			}
		} finally {
			removeDirectory(home);
		}
	});

	it("names the root that set an empty lens accept, past a nested file that sets no lens", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("lenses:", "  design:", "    route: { model: root/model, accept: [] }"),
		});
		for (const nested of [
			["tiers:", "  fast: [guardrails]"],
			["lenses:", "  tests: { tier: heavy }"],
		]) {
			writeFiles(repo, { "services/melian.yaml": lines(...nested) });
			const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/a.ts"));
			expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml", key: "lenses.design.route.accept" });
		}
	});

	it("names the root that refused overrides on a lens route with no model, past a nested file that sets no lens", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", "  design:", "    route: { acceptOverridden: false }") });
		for (const nested of [
			["tiers:", "  fast: [guardrails]"],
			["lenses:", "  tests: { tier: heavy }"],
		]) {
			writeFiles(repo, { "services/melian.yaml": lines(...nested) });
			const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/a.ts"));
			expect(error).toMatchObject({
				code: "invalidValue",
				file: "melian.yaml",
				key: "lenses.design.route.acceptOverridden",
			});
		}
	});
});

describe("a configuration error that quotes a value from the file", () => {
	const hostile = String.raw`\e[2J\u202Eevil`;
	it.each([
		[
			"a fallback's model",
			lines(
				"models:",
				"  heavy:",
				"    model: faux/a",
				`    fallbacks: [{ model: "faux/c${hostile}", thinking: medium }]`,
			),
		],
		["a lens's name", lines("lenses:", `  "design${hostile}":`, "    route: { thinking: low }")],
		["a glob", lines("lenses:", "  design:", `    paths: ["../${hostile}"]`)],
	])("writes ESC and U+202E in %s as visible escapes", async (_what, text) => {
		writeFiles(repo, { "melian.yaml": text });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml" });
		expect(error.message).not.toMatch(/[\u001b\u202e]/);
		expect(error.message).toContain(String.raw`\u001b[2J\u202eevil`);
	});

	it("writes a line break in a lens's name as a visible escape, so it cannot start a line of its own", async () => {
		writeFiles(repo, { "melian.yaml": lines("lenses:", '  "design\\nP0 forged":', "    route: { thinking: low }") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidValue", file: "melian.yaml" });
		expect(error.message).not.toContain("\n");
		expect(error.message).toContain(String.raw`design\u000aP0 forged`);
	});

	it("keeps the line breaks of a YAML syntax error, so its caret stays under the column it names", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  heavy: [faux/a", "tiers: {}") });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidYaml", file: "melian.yaml" });
		expect(error.message).not.toContain(String.raw`\u000a`);
		expect(error.message.split("\n").some((line) => /^ {4}\| *\^/.test(line))).toBe(true);
	});

	it("lets no line of a YAML syntax error from a path or a quoted line start at the left margin", async () => {
		const folder = "svc\nP0  forged";
		writeFiles(repo, {
			[`${folder}/melian.yaml`]: lines("ok    plan  heavy routed, review passed", "models: ["),
			[`${folder}/a.ts`]: "",
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, `${folder}/a.ts`));
		expect(error).toMatchObject({ code: "invalidYaml" });
		const [first, ...rest] = error.message.split("\n");
		expect(first).toContain(String.raw`svc\u000aP0  forged/melian.yaml: `);
		expect(rest.length).toBeGreaterThan(0);
		expect(rest.every((line) => line.startsWith("    | "))).toBe(true);
	});

	it("writes ESC in a YAML syntax error's quoted line as a visible escape, and keeps its line breaks", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", `  heavy: [faux/a${String.raw`\e[2J`}`, "tiers: {}").replace("\\e", "\u001b"),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject({ code: "invalidYaml", file: "melian.yaml" });
		expect(error.message).not.toMatch(/\u001b/);
		expect(error.message).toContain(String.raw`\u001b[2J`);
		expect(error.message).toContain("\n");
	});
});

describe("a route whose fallback names a level", () => {
	const levelled = "fallbacks: [faux/b, { model: faux/c, thinking: medium }]";
	const refused = (key: string, file: string) => ({ code: "invalidValue", file, key: `${key}.thinking` });
	const message = (key: string) =>
		`"${key}.fallbacks" names a thinking level for faux/c, so the route must name its own; set "${key}.thinking"`;

	it.each([
		["models.heavy", lines("models:", "  heavy:", "    model: faux/a", `    ${levelled}`)],
		["models.verifier", lines("models:", "  verifier:", "    model: faux/a", `    ${levelled}`)],
		["lenses.design.route", lines("lenses:", "  design:", "    route:", "      model: faux/a", `      ${levelled}`)],
	])("refuses %s with no level of its own", async (key, text) => {
		writeFiles(repo, { "melian.yaml": text });
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject(refused(key, "melian.yaml"));
		expect(error.message).toBe(`melian.yaml: ${message(key)}`);
	});

	it.each([
		["models.heavy", lines("models:", "  heavy:", "    model: faux/a", "    thinking: low", `    ${levelled}`)],
		["models.verifier", lines("models:", "  verifier:", "    model: faux/a", "    thinking: low", `    ${levelled}`)],
		[
			"lenses.design.route",
			lines("lenses:", "  design:", "    route:", "      model: faux/a", "      thinking: low", `      ${levelled}`),
		],
	])("loads %s that names its own level", async (_key, text) => {
		writeFiles(repo, { "melian.yaml": text });
		await expect(loadConfig(repo, { kind: "worktree" }, "a.ts")).resolves.toBeDefined();
	});

	it("refuses a preference file's levelled fallbacks on a committed route that names no level, naming that file", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: faux/a"),
			"melian.local.yaml": lines("models:", "  heavy:", `    ${levelled}`),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject(refused("models.heavy", "melian.local.yaml"));
	});

	it("loads a preference file's levelled fallbacks on a committed route that names its level", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: faux/a", "    thinking: low"),
			"melian.local.yaml": lines("models:", "  heavy:", `    ${levelled}`),
		});
		const { config } = await loadConfig(repo, { kind: "worktree" }, "a.ts");
		expect(config.models.heavy).toMatchObject({ thinking: "low" });
	});

	it("refuses committed levelled fallbacks with no route level, though a preference file names one", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: faux/a", `    ${levelled}`),
			"melian.local.yaml": lines("models:", "  heavy:", "    thinking: high"),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject(refused("models.heavy", "melian.yaml"));
		expect(error.message).toBe(`melian.yaml: ${message("models.heavy")}`);
	});

	it("loads a route whose fallback entry is an object that names no level, with no level of its own", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: faux/a", "    fallbacks: [{ model: faux/b }]"),
		});
		await expect(loadConfig(repo, { kind: "worktree" }, "a.ts")).resolves.toBeDefined();
	});

	it("names the file that wrote the fallbacks, not a nearer melian.yaml that wrote none", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: faux/a", `    ${levelled}`),
			"services/melian.yaml": lines("lenses:", "  correctness:", "    enabled: true"),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "services/a.ts"));
		expect(error).toMatchObject(refused("models.heavy", "melian.yaml"));
	});

	it("names melian.yaml when committed fallbacks name a level the committed route does not, though a preference writes fallbacks and a level", async () => {
		writeFiles(repo, {
			"melian.yaml": lines("models:", "  heavy:", "    model: faux/a", `    ${levelled}`),
			"melian.local.yaml": lines("models:", "  heavy:", "    thinking: high", `    ${levelled}`),
		});
		const error = await rejection(loadConfig(repo, { kind: "worktree" }, "a.ts"));
		expect(error).toMatchObject(refused("models.heavy", "melian.yaml"));
	});

	it("loads a route whose fallbacks name no level, with no level of its own", async () => {
		writeFiles(repo, { "melian.yaml": lines("models:", "  heavy:", "    model: faux/a", "    fallbacks: [faux/b]") });
		await expect(loadConfig(repo, { kind: "worktree" }, "a.ts")).resolves.toBeDefined();
	});
});
