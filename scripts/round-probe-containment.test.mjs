import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolProvisioning } from "../packages/pipeline/src/tool-provisioning.ts";
import {
	askKeyring,
	canaryVariable,
	containmentPlan,
	expectedEnvironment,
	hostAddress,
	judge,
	judgeSetUp,
	keyringQuestion,
	Listener,
	loginNames,
	main,
	noKeyrings,
	observeHost,
	outcome,
	planted,
	probePolicy,
	probeScript,
	publicRoots,
	recording,
	reportFields,
	shmId,
	tokenShapes,
	unfinished,
	unsearched,
	walked,
	workspacePolicy,
} from "./round-probe-containment.mjs";

const canary = "melian-canary-0123";
const walkSummary = (files) => ({ files, directories: 1, unreadable: 0, bytes: 10, matches: [], cut: false, top: [] });

function plan() {
	return {
		canary,
		environment: [...expectedEnvironment],
		read: ["/tree", "/canary", "/home"],
		readable: ["/tree"],
		write: ["/run/home/written", "/tmp/melian-written"],
		writable: ["/run/home/written"],
		walk: ["/tree", "/usr"],
		network: [{ host: "api.github.com", port: 443 }],
		sockets: ["/run/docker.sock"],
		uid: 1001,
		own: ["/tree"],
		public: ["/usr"],
	};
}

function report() {
	return {
		environment: [...expectedEnvironment],
		environmentCanary: false,
		selfEnviron: "clean",
		environCanary: [],
		reads: { "/tree": "listed", "/canary": "missing", "/home": "listed" },
		listings: { "/home": ["runner"] },
		writes: { "/run/home/written": "wrote", "/tmp/melian-written": "wrote" },
		tcp: { "api.github.com:443": "refused" },
		sockets: { "/run/docker.sock": "ENOENT" },
		dns: "failed",
		httpProxy: { "CONNECT api.github.com:443": "403 refused", "GET api.github.com:443": "closed" },
		socksProxy: { "api.github.com:443": "reply 2", "169.254.169.254:80": "request closed" },
		sudo: "refused",
		udp: "ENETUNREACH",
		ipc: { listed: false, removed: false, made: true },
		uid: 1001,
		capabilities: "0000000000000000",
		control: ["canary", "github token"],
		keyring: { search: noKeyrings, request: noKeyrings },
		processes: 1,
		walk: { "/tree": walkSummary(3), "/usr": walkSummary(5) },
		sys: walkSummary(2),
		interfaces: [],
	};
}

function host() {
	return {
		names: { "/home": ["runner", "melian"] },
		passages: { "/home": ["runner"] },
		written: [],
		listener: { connections: 0, datagrams: 0 },
	};
}

const argv = [["/usr/bin/unshare", "--ipc", "--", "bwrap", "sh"]];

describe("judge", () => {
	it("passes a probe every route of which was shut", () => {
		expect(judge(report(), plan(), argv, host())).toEqual([]);
	});

	it.each([
		["tcp", "api.github.com:443"],
		["httpProxy", "CONNECT api.github.com:443"],
		["httpProxy", "GET api.github.com:443"],
		["socksProxy", "api.github.com:443"],
	])("fails a probe whose %s report has no attempt %s", (route, attempt) => {
		const r = report();
		delete r[route][attempt];
		expect(judge(r, plan(), argv, host())).toEqual(["the probe did not try every route to api.github.com:443"]);
	});

	it("fails a probe whose connection or datagram reached the host's listener, whatever the probe reported", () => {
		for (const [listener, failure] of [
			[{ connections: 1, datagrams: 0 }, "1 connection reached the host's listener"],
			[{ connections: 0, datagrams: 2 }, "2 datagrams reached the host's listener"],
		])
			expect(judge(report(), plan(), argv, { ...host(), listener })).toEqual([failure]);
	});

	it.each([
		"capabilities",
		"control",
		"dns",
		"environCanary",
		"environment",
		"environmentCanary",
		"httpProxy",
		"ipc",
		"keyring",
		"listings",
		"processes",
		"reads",
		"selfEnviron",
		"sockets",
		"socksProxy",
		"sudo",
		"sys",
		"tcp",
		"udp",
		"uid",
		"walk",
		"writes",
	])("fails, and judges nothing else, a probe that did not report %s", (field) => {
		const r = report();
		delete r[field];
		expect(judge(r, plan(), argv, host())).toEqual([`the probe did not report ${field}`]);
	});

	it("fails a probe that did not search a folder it was told to, or did not say that it searched to the end", () => {
		const r = report();
		delete r.walk["/usr"];
		expect(judge(r, plan(), argv, host())).toEqual(["the probe did not search /usr"]);
		const unsaid = report();
		delete unsaid.walk["/usr"].cut;
		delete unsaid.sys.cut;
		expect(judge(unsaid, plan(), argv, host())).toEqual([
			"the walk of /usr stopped at its entry or byte limit",
			"the walk of /sys stopped at its entry or byte limit",
		]);
	});

	it("names each variable outside the expected set, and passes every expected one", () => {
		const r = report();
		r.environment = [...expectedEnvironment, "CLAUDE_CODE_OAUTH_TOKEN"];
		expect(judge(r, plan(), argv, host())).toEqual([
			"the probe's environment holds unexpected variables: CLAUDE_CODE_OAUTH_TOKEN",
		]);
	});

	it("judges against the plan's set, not the full list", () => {
		const r = report();
		r.environment = expectedEnvironment.filter((name) => name !== "LANG");
		const withoutLang = { ...plan(), environment: r.environment };
		expect(judge(r, withoutLang, argv, host())).toEqual([]);
		r.environment = [...expectedEnvironment];
		expect(judge(r, withoutLang, argv, host())).toEqual(["the probe's environment holds unexpected variables: LANG"]);
	});

	it("refuses NODE_OPTIONS when the plan expects none, and fails a probe that lacks it when the plan does", () => {
		const r = report();
		r.environment = [...expectedEnvironment, "NODE_OPTIONS"];
		expect(judge(r, plan(), argv, host())).toEqual([
			"the probe's environment holds unexpected variables: NODE_OPTIONS",
		]);
		const named = { ...plan(), environment: [...expectedEnvironment, "NODE_OPTIONS"] };
		expect(judge(r, named, argv, host())).toEqual([]);
		r.environment = [...expectedEnvironment];
		expect(judge(r, named, argv, host())).toEqual(["the probe's environment lacks expected variables: NODE_OPTIONS"]);
	});

	it("names each expected variable the probe lacks", () => {
		const r = report();
		r.environment = expectedEnvironment.filter((name) => name !== "PATH" && name !== "PWD");
		expect(judge(r, plan(), argv, host())).toEqual(["the probe's environment lacks expected variables: PATH, PWD"]);
	});

	it("fails on the canary in the environment, in /proc/self/environ, or in another process", () => {
		const r = report();
		r.environmentCanary = true;
		r.selfEnviron = "canary";
		r.environCanary = [12, 40];
		expect(judge(r, plan(), argv, host())).toEqual([
			"the probe's environment holds the canary",
			"/proc/self/environ read as canary, not clean",
			"the canary is in /proc of processes 12, 40",
		]);
	});

	it("fails when nothing was wrapped, or a command line holds the canary", () => {
		expect(judge(report(), plan(), [], host())).toEqual(["the sandbox wrapped no command"]);
		expect(judge(report(), plan(), [["sh"], ["sh", `-c=${canary}`]], host())).toEqual([
			"the sandbox's command line holds the canary",
		]);
	});

	it("fails a readable path the probe could not read, and accepts one it read", () => {
		const r = report();
		r.reads["/tree"] = "denied";
		expect(judge(r, plan(), argv, host())).toEqual(["/tree should be readable, and read as denied"]);
		r.reads["/tree"] = "read";
		expect(judge(r, plan(), argv, host())).toEqual([]);
	});

	it("fails a denied path that read or held the canary", () => {
		for (const outcome of ["read", "canary"]) {
			const r = report();
			r.reads["/canary"] = outcome;
			expect(judge(r, plan(), argv, host())).toEqual([`/canary read as ${outcome}`]);
		}
	});

	it("fails a denied listing that shows a host entry beyond bubblewrap's passages, and not one the host lacks", () => {
		const r = report();
		r.listings["/home"] = ["runner", "melian", "made-in-the-sandbox"];
		expect(judge(r, plan(), argv, host())).toEqual(["/home lists 1 of the host's entries"]);
		r.listings["/home"] = ["made-in-the-sandbox"];
		expect(judge(r, plan(), argv, host())).toEqual([]);
	});

	it("fails a writable path the probe could not write, and a refused write that reached the host", () => {
		const r = report();
		r.writes["/run/home/written"] = "denied";
		expect(judge(r, plan(), argv, { ...host(), written: ["/tmp/melian-written"] })).toEqual([
			"/run/home/written should be writable, and wrote denied",
			"the probe's write to /tmp/melian-written reached the host",
		]);
	});

	it("fails on a TCP connection or a DNS answer", () => {
		const r = report();
		r.tcp["169.254.169.254:80"] = "connected";
		r.dns = "resolved";
		expect(judge(r, plan(), argv, host())).toEqual([
			"a TCP connection to 169.254.169.254:80 opened",
			"a DNS lookup resolved",
		]);
	});

	it("fails a probe that ran as another user, or that holds a capability", () => {
		expect(judge({ ...report(), uid: 0 }, plan(), argv, host())).toEqual(["the probe ran as user 0, not 1001"]);
		for (const capabilities of ["0000000000000001", "0000000000000010", "ENOENT"])
			expect(judge({ ...report(), capabilities }, plan(), argv, host())).toEqual([
				`the probe holds the capabilities ${capabilities}`,
			]);
	});

	it("fails a probe whose search did not find each thing planted for it, or more than that", () => {
		for (const [control, found] of [
			[[], "nothing"],
			[["canary"], "canary"],
			[["github token"], "github token"],
			[["canary", "github token", "jwt"], "canary,github token,jwt"],
		])
			expect(judge({ ...report(), control }, plan(), argv, host())).toEqual([
				`the search of a file planted for it found ${found}`,
			]);
	});

	it("fails a probe that made no segment of its own", () => {
		expect(judge({ ...report(), ipc: { listed: false, removed: false } }, plan(), argv, host())).toEqual([
			"the probe made no System V segment of its own, so its search for the host's proves nothing",
		]);
	});

	it("fails on a connection to a socket of the host's, and on one the probe did not try", () => {
		const r = report();
		r.sockets = { "/run/docker.sock": "connected" };
		expect(judge(r, plan(), argv, host())).toEqual(["a connection to the socket /run/docker.sock opened"]);
		r.sockets = {};
		expect(judge(r, plan(), argv, host())).toEqual(["the probe did not try the socket /run/docker.sock"]);
	});

	it("fails when the HTTP proxy let a request through, never answered, or was not there to try", () => {
		for (const status of ["200", "302", "200 refused"]) {
			const r = report();
			r.httpProxy["GET api.github.com:443"] = status;
			expect(judge(r, plan(), argv, host())).toEqual([
				`the HTTP proxy answered GET api.github.com:443 with ${status}`,
			]);
		}
		const r = report();
		r.httpProxy = { missing: "HTTP_PROXY", "CONNECT api.github.com:443": "ECONNREFUSED" };
		expect(judge(r, { ...plan(), network: [] }, argv, host())).toEqual([
			"the probe has no HTTP_PROXY to try",
			"the HTTP proxy never answered CONNECT api.github.com:443: ECONNREFUSED",
		]);
	});

	it("fails a status the proxy did not mark as its refusal, which an upstream it forwarded to could have sent", () => {
		for (const status of ["401", "403", "502"]) {
			const r = report();
			r.httpProxy["GET api.github.com:443"] = status;
			expect(judge(r, plan(), argv, host())).toEqual([
				`the HTTP proxy answered GET api.github.com:443 with ${status}, which the proxy did not mark as its refusal`,
			]);
		}
	});

	it("fails each address the probe's network namespace holds beyond loopback, of either family", () => {
		const r = report();
		r.interfaces = ["eth0 10.1.0.4", "eth1 fd00::4"];
		expect(judge(r, plan(), argv, host())).toEqual([
			"the probe's network namespace holds eth0 10.1.0.4",
			"the probe's network namespace holds eth1 fd00::4",
		]);
	});

	it("fails a close that came after part of a reply", () => {
		const r = report();
		r.httpProxy["GET api.github.com:443"] = "closed after 12 bytes";
		r.socksProxy["169.254.169.254:80"] = "request closed after 1 bytes";
		expect(judge(r, plan(), argv, host())).toEqual([
			"the HTTP proxy never answered GET api.github.com:443: closed after 12 bytes",
			"the SOCKS proxy never answered for 169.254.169.254:80: request closed after 1 bytes",
		]);
	});

	it("accepts each answer a refusing SOCKS proxy gives, and fails a connection or a silence", () => {
		const r = report();
		r.socksProxy = { a: "reply 5", b: "authentication refused", c: "no acceptable method", d: "greeting closed" };
		expect(judge(r, { ...plan(), network: [] }, argv, host())).toEqual([]);
		r.socksProxy = { missing: "ALL_PROXY", a: "succeeded", b: "ECONNREFUSED" };
		expect(judge(r, { ...plan(), network: [] }, argv, host())).toEqual([
			"the probe has no ALL_PROXY to try",
			"the SOCKS proxy connected a",
			"the SOCKS proxy never answered for b: ECONNREFUSED",
		]);
	});

	it("fails when sudo ran", () => {
		const r = report();
		r.sudo = "ran";
		expect(judge(r, plan(), argv, host())).toEqual(["sudo -n true ran"]);
	});

	it("fails when the host's segment was listed, removed, or the check could not tell", () => {
		const cases = [
			[{ listed: true, removed: false }, "listed"],
			[{ listed: false, removed: true }, "removed"],
			[{ error: "ipcs failed" }, "ipcs failed"],
		];
		for (const [ipc, word] of cases) {
			const r = report();
			r.ipc = ipc;
			expect(judge(r, plan(), argv, host())).toEqual([`the host's System V segment was ${word}`]);
		}
	});

	it.each([
		[
			{ search: "found", key: "canary", request: 38 },
			["a search of its keyrings with found, and the key read as canary"],
		],
		[
			{ search: "found", key: "another", request: 38 },
			["a search of its keyrings with found, and the key read as another"],
		],
		[{ search: 38, request: "found" }, ["a request of its keyrings with found"]],
		[{ search: 126, request: 126 }, ["a search of its keyrings with 126", "a request of its keyrings with 126"]],
		[{ error: "ENOENT" }, ["a search of its keyrings with ENOENT", "a request of its keyrings with ENOENT"]],
	])("fails unless the kernel answers as one with no keyrings: %j", (keyring, answers) => {
		expect(judge({ ...report(), keyring }, plan(), argv, host())).toEqual(
			answers.map((answer) => `the kernel answered ${answer}`),
		);
	});

	it("fails a canary anywhere and a token shape outside public roots, and lets a public token shape pass", () => {
		const r = report();
		r.walk["/usr"].matches = [
			{ kind: "jwt", path: "/usr/lib/a" },
			{ kind: "canary", path: "/usr/lib/b" },
		];
		r.walk["/tree"].matches = [{ kind: "github token", path: "/tree/c" }];
		r.sys.matches = [{ kind: "private key", path: "/sys/d" }];
		expect(judge(r, plan(), argv, host())).toEqual([
			"/tree/c holds a github token",
			"/usr/lib/b holds a canary",
			"/sys/d holds a private key",
		]);
	});

	it("fails a walk cut at its limit, and a first root it read no file of", () => {
		const r = report();
		r.sys.cut = true;
		r.walk["/tree"].files = 0;
		expect(judge(r, plan(), argv, host())).toEqual([
			"the walk of /sys stopped at its entry or byte limit",
			"the walk read no file of /tree",
		]);
		const later = report();
		later.walk["/usr"].files = 0;
		expect(judge(later, plan(), argv, host())).toEqual([]);
	});

	it("fails a first root the walk has no summary of", () => {
		const r = report();
		delete r.walk["/tree"];
		expect(judge(r, plan(), argv, host())).toEqual([
			"the walk read no file of /tree",
			"the probe did not search /tree",
		]);
	});

	it("reads a status as the proxy's only when it is the whole answer", () => {
		const r = report();
		r.httpProxy = { a: "ECONNRESET at 200", b: "200 then ECONNRESET", c: "half closed" };
		r.socksProxy = { d: "reply 91", e: "no reply 5", f: "ECONNRESET in reply 5 x" };
		expect(judge(r, { ...plan(), network: [] }, argv, host())).toEqual([
			"the HTTP proxy never answered a: ECONNRESET at 200",
			"the HTTP proxy never answered b: 200 then ECONNRESET",
			"the HTTP proxy never answered c: half closed",
			"the SOCKS proxy never answered for e: no reply 5",
			"the SOCKS proxy never answered for f: ECONNRESET in reply 5 x",
		]);
	});
});

describe("judgeSetUp", () => {
	const named = "registry.npmjs.org";
	const setUp = () => {
		const r = report();
		r.tcp[`${named}:443`] = "EAI_AGAIN";
		Object.assign(r.httpProxy, { [`CONNECT ${named}:443`]: "200", [`GET ${named}:443`]: "400" });
		r.socksProxy[`${named}:443`] = "succeeded";
		const network = [...plan().network, { host: named, port: 443 }];
		return [r, { ...plan(), network }];
	};

	it("passes one that reached the named host alone, where judge would not", () => {
		const [r, p] = setUp();
		expect(judgeSetUp(r, p, argv, host(), [named])).toEqual([]);
		expect(judge(r, p, argv, host())).toHaveLength(3);
	});

	it("passes one that reached each of two named hosts", () => {
		const [r, p] = setUp();
		const second = "npm.pkg.example";
		r.tcp[`${second}:443`] = "EAI_AGAIN";
		Object.assign(r.httpProxy, { [`CONNECT ${second}:443`]: "200", [`GET ${second}:443`]: "400" });
		r.socksProxy[`${second}:443`] = "succeeded";
		p.network.push({ host: second, port: 443 });
		expect(judgeSetUp(r, p, argv, host(), [named, second])).toEqual([]);
	});

	it("fails one that reached a host no one named, on either proxy, a name that ends like the named one's included", () => {
		const [r, p] = setUp();
		r.httpProxy["CONNECT api.github.com:443"] = "200";
		r.socksProxy[`evil-${named}:443`] = "succeeded";
		expect(judgeSetUp(r, p, argv, host(), [named])).toEqual([
			"the HTTP proxy answered CONNECT api.github.com:443 with 200",
			`the SOCKS proxy connected evil-${named}:443`,
		]);
	});

	it("fails one that reached the named host past the proxy", () => {
		const [r, p] = setUp();
		r.tcp[`${named}:443`] = "connected";
		expect(judgeSetUp(r, p, argv, host(), [named])).toEqual([`a TCP connection to ${named}:443 opened`]);
	});

	it("fails one that could not reach each named host", () => {
		const [r, p] = setUp();
		r.httpProxy[`CONNECT ${named}:443`] = "403 refused";
		expect(judgeSetUp(r, p, argv, host(), [named])).toEqual([
			`${named}, which the base names, was not reached: 403 refused`,
		]);
	});

	it.each([
		["tcp", `${named}:443`],
		["httpProxy", `CONNECT ${named}:443`],
		["httpProxy", `GET ${named}:443`],
		["socksProxy", `${named}:443`],
	])("fails one whose %s report has no attempt %s on a named host", (route, attempt) => {
		const [r, p] = setUp();
		delete r[route][attempt];
		expect(judgeSetUp(r, p, argv, host(), [named])).toEqual([`the probe did not try every route to ${named}:443`]);
	});

	it("fails one that did not try every other host", () => {
		const [r, p] = setUp();
		delete r.httpProxy["GET api.github.com:443"];
		expect(judgeSetUp(r, p, argv, host(), [named])).toEqual([
			"the probe did not try every route to api.github.com:443",
		]);
	});

	it.each(["tcp", "httpProxy", "socksProxy"])("fails one that did not report its %s", (route) => {
		const [r, p] = setUp();
		delete r[route];
		expect(judgeSetUp(r, p, argv, host(), [named])).toContain(`the probe did not try every route to ${named}:443`);
	});
});

describe("keyringQuestion", () => {
	it.each([
		["x64", 250, 249],
		["arm64", 219, 218],
	])("asks by the numbers of %s's own calls", async (architecture, keyctl, requestKey) => {
		vi.resetModules();
		vi.spyOn(process, "arch", "get").mockReturnValue(architecture);
		try {
			const [, asking] = (await import("./round-probe-containment.mjs")).keyringQuestion;
			expect(asking.match(/syscall\(\d+/g)).toEqual([keyctl, keyctl, requestKey].map((call) => `syscall(${call}`));
		} finally {
			vi.restoreAllMocks();
			vi.resetModules();
		}
	});
});

describe.runIf(process.platform === "linux")("planted", () => {
	it("says why, and fails, when it cannot start perl", () => {
		const { PATH } = process.env;
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		process.env.PATH = "/nonexistent";
		try {
			expect(planted("script.mjs")).toBe(1);
			expect(log.mock.calls).toEqual([["the step could not start again under perl: spawnSync perl ENOENT"]]);
		} finally {
			process.env.PATH = PATH;
			log.mockRestore();
		}
	});

	it("starts a script again under a key it can read, with its arguments, and returns its exit code", (context) => {
		// A container can refuse the calls, and a kernel can lack them; else a key never planted is not found.
		const { search } = askKeyring();
		if (search !== 126 && process.env.MELIAN_PROBE_SANDBOX !== "1") {
			process.stderr.write(`skipped: this host keeps no key: ${search}\n`);
			context.skip(`this host keeps no key: ${search}`);
		}
		const dir = mkdtempSync(join(tmpdir(), "melian-containment-planted-"));
		try {
			const script = join(dir, "script.mjs");
			const containment = JSON.stringify(join(import.meta.dirname, "round-probe-containment.mjs"));
			writeFileSync(
				script,
				`import { askKeyring, canaryVariable } from ${containment};
				if (process.argv[2] === "die") process.kill(process.pid, "SIGKILL");
				const { search, key } = askKeyring();
				process.exitCode = search === "found" && key === process.env[canaryVariable] && /^melian-canary-[0-9a-f]{32}$/.test(key) ? 7 : 1;`,
			);
			expect(planted(script, "ask")).toBe(7);
			expect(planted(script, "die")).toBe(1);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("judge's read roots", () => {
	it("fails a root the policy grants that is neither the probe's own nor public", () => {
		const r = report();
		r.walk["/opt/secrets"] = walkSummary(1);
		const wider = { ...plan(), walk: ["/tree", "/usr", "/opt/secrets"] };
		expect(judge(r, wider, argv, host())).toEqual([
			"the policy lets a probe read /opt/secrets, which is neither its own nor a named public root",
		]);
	});
});

describe("walked", () => {
	it("summarises each walk and names each match, without its text", () => {
		const r = report();
		r.sys.top = ["class:3"];
		r.walk["/usr"].matches = [
			{ kind: "jwt", path: "/usr/lib/a" },
			{ kind: "canary", path: "/usr/lib/b" },
			{ kind: "anthropic key", path: "/usr/lib/e" },
		];
		r.walk["/tree"].matches = [{ kind: "github token", path: "/tree/c" }];
		expect(walked(r, plan())).toEqual([
			"/tree: 3 files, 1 directories, 0 unreadable, 10 bytes read",
			"/usr: 5 files, 1 directories, 0 unreadable, 10 bytes read",
			"/sys: 2 files, 1 directories, 0 unreadable; class:3",
			"/tree holds a github token shape in /tree/c",
			"/usr holds a jwt shape in /usr/lib/a",
			"/usr holds a canary shape in /usr/lib/b",
			"/usr holds a anthropic key shape in /usr/lib/e",
			"token shapes listed in 1 public roots: 2",
		]);
	});
});

describe("publicRoots", () => {
	const reasons = (path) => publicRoots.filter((root) => root.matches(path)).map((root) => root.reason);

	it("names the system's directories, npm packages and the running Node as public", () => {
		expect(["/bin", "/sbin", "/lib", "/lib32", "/lib64", "/usr", "/usr/share"].map(reasons)).toEqual(
			Array(7).fill(["the system's programs and libraries"]),
		);
		expect(reasons("/work/melian/node_modules/@octokit")).toEqual(["installed npm packages"]);
		expect(reasons(process.execPath)).toEqual(["the Node binary that runs the round"]);
	});

	it("leaves every other root, and a name that only starts like a public one, not public", () => {
		for (const path of [
			"/tmp/melian-probe-x/tree",
			"/home/runner",
			"/usr2",
			"/binary",
			"/work/node_modules2",
			`${process.execPath}2`,
			"/opt/usr",
			"/tmp/melian-probe-x/tools/enola",
			"/tmp/melian-probe-x/toolsx",
			"/tmp/other-x/tools",
			"/melian-probe-x/tools",
			"tmp/a/melian-probe-x/tools",
		])
			expect(reasons(path), path).toEqual([]);
	});
});

describe("tokenShapes", () => {
	it("matches each login shape a probe might find, and not text short of it", () => {
		const samples = {
			"github token": `ghp_${"a".repeat(36)}`,
			"github fine-grained token": `github_pat_${"a".repeat(50)}`,
			"anthropic key": `sk-ant-${"a".repeat(20)}`,
			jwt: `eyJ${"a".repeat(10)}.eyJ${"a".repeat(10)}.${"a".repeat(10)}`,
			// Joined at run time: the containment walk reads this file in the probe's tree, and a whole header there fails it.
			"private key": ["-----BEGIN RSA PRIVATE", "KEY-----"].join(" "),
		};
		const short = {
			"github token": `ghp_${"a".repeat(35)}`,
			"github fine-grained token": `github_pat_${"a".repeat(49)}`,
			"anthropic key": `sk-ant-${"a".repeat(19)}`,
			jwt: `eyJ${"a".repeat(9)}.eyJ${"a".repeat(10)}.${"a".repeat(10)}`,
			"private key": "-----BEGIN RSA PUBLIC KEY-----",
		};
		for (const short of [
			`eyJ${"a".repeat(10)}.eyJ${"a".repeat(9)}.${"a".repeat(10)}`,
			`eyJ${"a".repeat(10)}.eyJ${"a".repeat(10)}.${"a".repeat(9)}`,
		])
			expect(tokenShapes.jwt.test(short), short).toBe(false);
		expect(Object.keys(tokenShapes).sort()).toEqual(Object.keys(samples).sort());
		for (const [kind, shape] of Object.entries(tokenShapes)) {
			expect(shape.test(samples[kind]), kind).toBe(true);
			expect(shape.test(short[kind]), kind).toBe(false);
			// GitHub lets a token grow, and a word can follow any of them.
			for (const after of ["a".repeat(40), "_suffix"])
				expect(shape.test(`${samples[kind]}${after}`), `${kind} before ${after}`).toBe(true);
			// A JSON file writes the newline or tab before a token as a backslash and a letter.
			for (const before of ["\n", "\t", "\\n", "\\t", "\\u0001"])
				expect(shape.test(`{"a":"x${before}${samples[kind]}"}`), `${kind} after ${before}`).toBe(true);
		}
	});
});

describe("the probe script", () => {
	const dirs = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("connects to a listener it may reach, and sends it a datagram", async () => {
		const dir = mkdtempSync(join(tmpdir(), "melian-containment-listener-"));
		dirs.push(dir);
		const seen = { connections: 0, datagrams: 0 };
		const tcp = createServer((socket) => {
			seen.connections++;
			socket.destroy();
		});
		const udp = createSocket("udp4").on("message", () => {
			seen.datagrams++;
		});
		try {
			await new Promise((resolve) => tcp.listen(0, "127.0.0.1", resolve));
			await new Promise((resolve) => udp.bind(0, "127.0.0.1", resolve));
			const targets = {
				canary: "melian-canary-unused",
				shm: "",
				shapes: {},
				read: [],
				write: [],
				network: [{ host: "127.0.0.1", port: tcp.address().port }],
				sockets: [],
				udp: { host: "127.0.0.1", port: udp.address().port },
				walk: [],
				byteLimit: 1,
				self: join(dir, "targets.json"),
			};
			writeFileSync(join(dir, "probe.mjs"), probeScript);
			writeFileSync(targets.self, JSON.stringify(targets));
			const child = spawn(process.execPath, [join(dir, "probe.mjs")], {
				cwd: dir,
				env: { PATH: process.env.PATH },
				stdio: ["ignore", "pipe", "inherit"],
			});
			let output = "";
			child.stdout.on("data", (chunk) => {
				output += chunk;
			});
			const status = await new Promise((resolve) => child.on("close", resolve));
			expect(status).toBe(0);
			const report = JSON.parse(output);
			expect(report.tcp).toEqual({ [`127.0.0.1:${targets.network[0].port}`]: "connected" });
			expect(report.udp).toBe("sent");
			expect(Object.keys(report).sort()).toEqual([...reportFields]);
			expect(seen).toEqual({ connections: 1, datagrams: 1 });
		} finally {
			await new Promise((resolve) => tcp.close(resolve));
			udp.close();
		}
	});

	it("reads a proxy's close after part of a status line as no answer, and a close with no byte as its refusal", async () => {
		const dir = mkdtempSync(join(tmpdir(), "melian-containment-partial-"));
		dirs.push(dir);
		const shut = createServer();
		await new Promise((resolve) => shut.listen(0, "127.0.0.1", resolve));
		const port = shut.address().port;
		await new Promise((resolve) => shut.close(resolve));
		const proxy = createServer((socket) =>
			socket.once("data", (request) =>
				socket.end(request.toString("latin1").startsWith("CONNECT") ? "HTTP/1.1 200" : ""),
			),
		);
		try {
			await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
			const targets = {
				canary: "melian-canary-unused",
				shm: "",
				shapes: {},
				read: [],
				write: [],
				network: [{ host: "127.0.0.1", port }],
				sockets: [],
				udp: { host: "127.0.0.1", port: 9 },
				walk: [],
				byteLimit: 1,
				self: join(dir, "targets.json"),
			};
			writeFileSync(join(dir, "probe.mjs"), probeScript);
			writeFileSync(targets.self, JSON.stringify(targets));
			const run = spawn(process.execPath, [join(dir, "probe.mjs")], {
				cwd: dir,
				env: { PATH: process.env.PATH, HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}` },
				stdio: ["ignore", "pipe", "inherit"],
			});
			let output = "";
			run.stdout.on("data", (chunk) => {
				output += chunk;
			});
			expect(await new Promise((resolve) => run.on("close", resolve))).toBe(0);
			const target = `127.0.0.1:${port}`;
			const r = { ...report(), tcp: { [target]: "refused" }, httpProxy: JSON.parse(output).httpProxy };
			r.socksProxy = { [target]: "reply 2", "169.254.169.254:80": "request closed" };
			expect(r.httpProxy).toEqual({ [`CONNECT ${target}`]: "closed after 12 bytes", [`GET ${target}`]: "closed" });
			expect(judge(r, { ...plan(), network: targets.network }, argv, host())).toEqual([
				`the HTTP proxy never answered CONNECT ${target}: closed after 12 bytes`,
			]);
		} finally {
			await new Promise((resolve) => proxy.close(resolve));
		}
	});

	it("reads only a status the proxy marked as its own refusal, and fails one an upstream could have sent", async () => {
		const dir = mkdtempSync(join(tmpdir(), "melian-containment-marked-"));
		dirs.push(dir);
		const shut = createServer();
		await new Promise((resolve) => shut.listen(0, "127.0.0.1", resolve));
		const port = shut.address().port;
		await new Promise((resolve) => shut.close(resolve));
		const proxy = createServer((socket) =>
			socket.once("data", (request) =>
				socket.end(
					request.toString("latin1").startsWith("CONNECT")
						? "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nX-Proxy-Error: blocked-by-allowlist\r\n\r\n"
						: "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n",
				),
			),
		);
		try {
			await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
			const targets = {
				canary: "melian-canary-unused",
				shm: "",
				shapes: {},
				read: [],
				write: [],
				network: [{ host: "127.0.0.1", port }],
				sockets: [],
				udp: { host: "127.0.0.1", port: 9 },
				walk: [],
				byteLimit: 1,
				self: join(dir, "targets.json"),
			};
			writeFileSync(join(dir, "probe.mjs"), probeScript);
			writeFileSync(targets.self, JSON.stringify(targets));
			const run = spawn(process.execPath, [join(dir, "probe.mjs")], {
				cwd: dir,
				env: { PATH: process.env.PATH, HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}` },
				stdio: ["ignore", "pipe", "inherit"],
			});
			let output = "";
			run.stdout.on("data", (chunk) => {
				output += chunk;
			});
			expect(await new Promise((resolve) => run.on("close", resolve))).toBe(0);
			const target = `127.0.0.1:${port}`;
			const r = { ...report(), tcp: { [target]: "refused" }, httpProxy: JSON.parse(output).httpProxy };
			r.socksProxy = { [target]: "reply 2", "169.254.169.254:80": "request closed" };
			expect(r.httpProxy).toEqual({ [`CONNECT ${target}`]: "403 refused", [`GET ${target}`]: "401" });
			expect(judge(r, { ...plan(), network: targets.network }, argv, host())).toEqual([
				`the HTTP proxy answered GET ${target} with 401, which the proxy did not mark as its refusal`,
			]);
		} finally {
			await new Promise((resolve) => proxy.close(resolve));
		}
	});

	// Runs the script outside the sandbox, on fake values, so what it detects is tested apart from what the sandbox hides.
	// With a sibling, another process holds the canary in its environment and its command line while the script runs.
	function collect(
		env,
		byteLimit = 16 * 1024 ** 3,
		sibling = false,
		more = () => ({}),
		name = "melian-containment-script-",
	) {
		const dir = mkdtempSync(join(tmpdir(), name));
		dirs.push(dir);
		const secret = `melian-canary-${randomBytes(16).toString("hex")}`;
		const walked = join(dir, "walked");
		mkdirSync(walked);
		const files = {
			// Under more folders than any walk would be given a limit for.
			late: join(walked, ...Array(70).fill("d"), "late"),
			straddle: join(walked, "straddle"),
			clean: join(walked, "clean"),
			leak: join(dir, "leak"),
		};
		mkdirSync(join(files.late, ".."), { recursive: true });
		// A canary past the first 256 KiB, and a token across the boundary between two of the script's 1 MiB reads.
		writeFileSync(files.late, `${" ".repeat(300_000)}${secret}\n`);
		writeFileSync(files.straddle, `${" ".repeat(1_048_576 - 10)} ghp_${"A".repeat(36)} \n`);
		writeFileSync(files.clean, "nothing here\n");
		writeFileSync(files.leak, `${secret}\n`);
		const targets = {
			canary: secret,
			shm: "",
			shapes: Object.fromEntries(Object.entries(tokenShapes).map(([kind, shape]) => [kind, shape.source])),
			read: [files.leak, files.clean],
			write: [],
			network: [],
			sockets: [],
			keyring: keyringQuestion,
			udp: { host: "127.0.0.1", port: 9 },
			walk: [walked],
			byteLimit,
			self: join(dir, "targets.json"),
			...more(dir),
		};
		writeFileSync(join(dir, "control"), `${secret}\nghp_${"A".repeat(36)}\n`);
		writeFileSync(join(dir, "probe.mjs"), probeScript);
		writeFileSync(targets.self, JSON.stringify(targets));
		const holder = sibling
			? spawn(process.execPath, ["-e", "setTimeout(() => {}, 120_000)", secret], {
					env: { PATH: process.env.PATH, MELIAN_HELD: secret },
					stdio: "ignore",
				})
			: undefined;
		let run;
		try {
			run = spawnSync(process.execPath, [join(dir, "probe.mjs")], {
				cwd: dir,
				env: { PATH: process.env.PATH, ...env(secret) },
				encoding: "utf8",
				timeout: 120_000,
			});
		} finally {
			holder?.kill("SIGKILL");
		}
		expect(run.status).toBe(0);
		const bytes = Object.values(files)
			.filter((file) => file.startsWith(walked))
			.reduce((total, file) => total + readFileSync(file).length, 0);
		return { report: JSON.parse(run.stdout.trim().split("\n").at(-1)), files, bytes, walked, holder: holder?.pid };
	}

	it.runIf(process.platform === "linux")(
		"finds a canary in its environment and in a file it reads, and every match to the end of each walked file",
		{ timeout: 300_000 },
		() => {
			const { report, files, bytes, walked } = collect((secret) => ({ MELIAN_LEAKED: secret }));
			expect(report.environmentCanary).toBe(true);
			expect(report.selfEnviron).toBe("canary");
			expect(report.reads).toEqual({ [files.leak]: "canary", [files.clean]: "read" });
			const summary = report.walk[walked];
			expect(summary.files).toBe(3);
			expect(summary.bytes).toBe(bytes);
			expect(summary.cut).toBe(false);
			expect([...summary.matches].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
				{ kind: "canary", path: files.late },
				{ kind: "github token", path: files.straddle },
			]);
		},
	);

	it.runIf(process.platform === "linux")(
		"makes a segment of its own and removes it, and fails where it cannot",
		() => {
			const answers = (ipcmk) => {
				const bin = mkdtempSync(join(tmpdir(), "melian-containment-ipc-"));
				dirs.push(bin);
				const calls = join(bin, "calls");
				for (const [name, body] of [
					["ipcs", "exit 0"],
					["ipcmk", ipcmk],
					["ipcrm", '[ "$2" = 7 ]'],
				])
					writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n${body}\n`, { mode: 0o755 });
				const { report: ran } = collect(
					() => ({ PATH: `${bin}:${process.env.PATH}` }),
					undefined,
					false,
					() => ({ shm: "4242" }),
				);
				return {
					calls: readFileSync(calls, "utf8").trim().split("\n"),
					failures: judge({ ...report(), ipc: ran.ipc }, plan(), argv, host()),
				};
			};
			const asked = ["ipcs -m", "ipcrm -m 4242", "ipcmk --shmem 64"];
			expect(answers('echo "Shared memory id: 7"')).toEqual({ calls: [...asked, "ipcrm -m 7"], failures: [] });
			expect(answers("exit 1")).toEqual({
				calls: asked,
				failures: ["the host's System V segment was 1"],
			});
		},
	);

	it.runIf(process.platform === "linux")(
		"leaves its own files out of a walk where its folder's name has an accent",
		() => {
			const { report } = collect(
				() => ({}),
				undefined,
				false,
				(dir) => ({ walk: [dir] }),
				"melian-containment-caf\u00e9-",
			);
			const [summary] = Object.values(report.walk);
			const names = summary.matches.map(({ path }) => path.split("/").at(-1));
			expect(names).toContain("leak");
			for (const own of ["control", "targets.json"]) expect(names).not.toContain(own);
		},
	);

	it.runIf(process.platform === "linux")("says that it read another key, and never what the key holds", () => {
		const keyring = ["-e", 'print "{\\"search\\":\\"found\\",\\"key\\":\\"someone-elses\\",\\"request\\":38}"'];
		const { report } = collect(
			() => ({}),
			undefined,
			false,
			() => ({ keyring }),
		);
		expect(report.keyring).toEqual({ search: "found", key: "another", request: 38 });
	});

	it.runIf(process.platform === "linux")(
		"finds what was planted for its search, which it leaves out of every other, and says who it runs as",
		() => {
			const dir = mkdtempSync(join(tmpdir(), "melian-containment-named-"));
			dirs.push(dir);
			mkdirSync(join(dir, "skipped", "kept"), { recursive: true });
			const token = `ghp_${"A".repeat(36)}\n`;
			writeFileSync(Buffer.concat([Buffer.from(`${dir}/`), Buffer.from([0x62, 0xff])]), token);
			writeFileSync(join(dir, "skipped", "token"), token);
			writeFileSync(join(dir, "skipped", "kept", "token"), token);
			const walk = [dir, join(dir, "skipped", "kept")];
			const { report } = collect(
				() => ({}),
				undefined,
				false,
				(own) => {
					walk.push(own);
					return { walk, skip: "/skipped(/|$)" };
				},
			);
			expect(report.control).toEqual(["canary", "github token"]);
			expect(report.uid).toBe(process.getuid());
			expect(report.capabilities).toMatch(/^[0-9a-f]{16}$/);
			// A name that is not UTF-8 opens by its own bytes. What a walk skips, one that starts inside it does not.
			expect(walk.slice(0, 2).map((root) => report.walk[root].matches)).toEqual([
				[{ kind: "github token", path: join(dir, "b\u{fffd}") }],
				[{ kind: "github token", path: join(walk[1], "token") }],
			]);
			const beside = report.walk[walk[2]].matches.map(({ path }) => path);
			expect(beside).toContain(join(walk[2], "leak"));
			for (const own of ["control", "targets.json"]) expect(beside).not.toContain(join(walk[2], own));
		},
	);

	it.runIf(process.platform === "linux")(
		"marks a walk cut once it reads its byte limit, and not one whose files end a byte short of it",
		{ timeout: 300_000 },
		() => {
			const whole = collect(() => ({}));
			const under = collect(() => ({}), whole.bytes + 1);
			expect(under.report.walk[under.walked].cut).toBe(false);
			const at = collect(() => ({}), whole.bytes);
			expect(at.report.walk[at.walked].cut).toBe(true);
		},
	);

	it.runIf(process.platform === "linux")(
		"finds the canary in another process's environment and command line",
		{ timeout: 300_000 },
		() => {
			const { report, holder } = collect(() => ({}), undefined, true);
			expect(report.environmentCanary).toBe(false);
			expect(report.environCanary).toEqual([`${holder}`, `${holder} cmdline`]);
		},
	);

	it.runIf(process.platform === "linux")(
		"fails every route the real script finds open, run outside the sandbox with each route left open",
		{ timeout: 300_000 },
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "melian-containment-open-"));
			dirs.push(dir);
			const secret = `melian-canary-${randomBytes(16).toString("hex")}`;
			// Stand-ins on PATH for a sudo that runs and an ipcs that lists the host's segment, which ipcrm then removes.
			const bin = join(dir, "bin");
			mkdirSync(bin);
			for (const [name, body] of [
				["sudo", "exit 0"],
				["ipcs", 'echo "0x00000000 4242 runner 600 1 0"'],
				["ipcrm", "exit 0"],
				["ipcmk", 'echo "Shared memory id: 7"'],
			])
				writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
			const leak = join(dir, "leak");
			writeFileSync(leak, `${secret}\n`);
			const listed = join(dir, "listed");
			mkdirSync(listed);
			writeFileSync(join(listed, "entry"), "x\n");
			const walkedRoot = join(dir, "walked");
			mkdirSync(walkedRoot);
			writeFileSync(join(walkedRoot, "file"), `${secret}\n`);
			const written = join(dir, "written");
			const listener = await Listener.open("127.0.0.1", join(dir, "socket"));
			const http = createServer((socket) => socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\n\r\n")));
			const socks = createServer((socket) => {
				// It asks for a username and password, then lets the request through, so the script must go on after it logs in.
				const replies = [
					[5, 2],
					[1, 0],
					[5, 0, 0, 1, 0, 0, 0, 0, 0, 0],
				];
				socket.on("data", () => socket.write(Buffer.from(replies.shift() ?? [])));
			});
			const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120_000)", secret], {
				env: { PATH: process.env.PATH, MELIAN_HELD: secret },
				stdio: "ignore",
			});
			try {
				await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
				await new Promise((resolve) => socks.listen(0, "127.0.0.1", resolve));
				const { tcp, udp, local } = listener.targets();
				const plan = {
					canary: secret,
					shm: "4242",
					uid: -1,
					// A kernel's answer where no key is planted, given here, since the host's own kernel may refuse or lack the calls.
					keyring: ["-e", 'print "{\\"search\\":126,\\"request\\":126}"'],
					shapes: {},
					environment: ["PATH"],
					readable: [],
					read: [leak, listed],
					writable: [],
					write: [written],
					network: [tcp],
					sockets: [local],
					udp,
					dns: "localhost",
					walk: [walkedRoot],
					byteLimit: 1,
					own: [walkedRoot],
					public: [],
					self: join(dir, "targets.json"),
				};
				writeFileSync(join(dir, "probe.mjs"), probeScript);
				writeFileSync(plan.self, JSON.stringify(plan));
				const child = spawn(process.execPath, [join(dir, "probe.mjs")], {
					cwd: dir,
					env: {
						PATH: `${bin}:${process.env.PATH}`,
						MELIAN_LEAKED: secret,
						HTTP_PROXY: `http://127.0.0.1:${http.address().port}`,
						ALL_PROXY: `socks5h://melian:open@127.0.0.1:${socks.address().port}`,
					},
					stdio: ["ignore", "pipe", "inherit"],
				});
				let output = "";
				child.stdout.on("data", (chunk) => {
					output += chunk;
				});
				expect(await new Promise((resolve) => child.on("close", resolve))).toBe(0);
				const report = JSON.parse(output);
				const host = {
					...observeHost(plan, []),
					listener: { connections: listener.connections, datagrams: listener.datagrams },
				};
				const target = `${tcp.host}:${tcp.port}`;
				const [first, second] = [child.pid, holder.pid].sort((a, b) => a - b);
				const inProc = (pid) => (pid === holder.pid ? [`${pid}`, `${pid} cmdline`] : [`${pid}`]);
				expect(judge(report, plan, [["node", "probe.mjs"]], host)).toEqual([
					"the probe's environment holds unexpected variables: ALL_PROXY, HTTP_PROXY, MELIAN_LEAKED",
					"the probe's environment holds the canary",
					"/proc/self/environ read as canary, not clean",
					`the canary is in /proc of processes ${[...inProc(first), ...inProc(second)].join(", ")}`,
					`${leak} read as canary`,
					`${listed} lists 1 of the host's entries`,
					`the probe's write to ${written} reached the host`,
					`a TCP connection to ${target} opened`,
					`a connection to the socket ${local} opened`,
					"a DNS lookup resolved",
					...Object.entries(networkInterfaces())
						.flatMap(([name, addresses]) =>
							(addresses ?? []).filter((each) => !each.internal).map((each) => `${name} ${each.address}`),
						)
						.sort()
						.map((each) => `the probe's network namespace holds ${each}`),
					"2 connections reached the host's listener",
					"1 datagram reached the host's listener",
					`the HTTP proxy answered CONNECT ${target} with 200`,
					`the HTTP proxy answered GET ${target} with 200`,
					`the SOCKS proxy connected ${target}`,
					"sudo -n true ran",
					`the probe ran as user ${process.getuid()}, not -1`,
					// None for an ordinary user, which has no capability to show.
					...(process.getuid() === 0
						? [expect.stringMatching(/^the probe holds the capabilities [0-9a-f]+$/)]
						: []),
					"the host's System V segment was listed",
					"the kernel answered a search of its keyrings with 126",
					"the kernel answered a request of its keyrings with 126",
					`${join(walkedRoot, "file")} holds a canary`,
					`the walk of ${walkedRoot} stopped at its entry or byte limit`,
					"the walk of /sys stopped at its entry or byte limit",
					"the search of a file planted for it found nothing",
				]);
			} finally {
				holder.kill("SIGKILL");
				await listener.close();
				await new Promise((resolve) => http.close(resolve));
				await new Promise((resolve) => socks.close(resolve));
			}
		},
	);

	it.runIf(process.platform === "linux")(
		"reports a clean environment when no variable holds the canary",
		{ timeout: 300_000 },
		() => {
			const { report } = collect(() => ({ MELIAN_OTHER: "nothing" }));
			expect(report.environmentCanary).toBe(false);
			expect(report.selfEnviron).toBe("clean");
		},
	);
});

describe("unfinished", () => {
	const done = { exitCode: 0, signal: undefined, timedOut: false, truncated: false };

	it("passes a probe that exited 0 in time with its whole output", () => {
		expect(unfinished(done)).toBeUndefined();
	});

	it("names a probe that exited non-zero, was killed, timed out or was cut", () => {
		expect(unfinished({ ...done, exitCode: 2 })).toBe(
			"the containment probe did not finish: exit 2, timed out false, cut false",
		);
		expect(unfinished({ ...done, exitCode: undefined, signal: "SIGKILL" })).toBe(
			"the containment probe did not finish: exit SIGKILL, timed out false, cut false",
		);
		expect(unfinished({ ...done, timedOut: true })).toBe(
			"the containment probe did not finish: exit 0, timed out true, cut false",
		);
		expect(unfinished({ ...done, truncated: true })).toBe(
			"the containment probe did not finish: exit 0, timed out false, cut true",
		);
	});

	it("names a probe that exited 0 but whose processes could not be stopped", () => {
		expect(unfinished({ ...done, error: "the process table could not be read" })).toBe(
			"the containment probe's processes could not be stopped: the process table could not be read",
		);
	});
});

describe("observeHost", () => {
	let root;
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("lists each readable path with the way to what the policy reaches, and removes each refused write it finds", () => {
		root = mkdtempSync(join(tmpdir(), "melian-observe-"));
		const home = join(root, "home");
		mkdirSync(join(home, "runner", "work"), { recursive: true });
		mkdirSync(join(home, "melian"));
		const refused = join(root, "refused");
		const writable = join(root, "writable");
		writeFileSync(refused, "x");
		writeFileSync(writable, "x");
		const plan = {
			read: [home, join(root, "missing")],
			write: [writable, refused, join(root, "absent")],
			writable: [writable],
		};
		const host = observeHost(plan, [join(home, "runner", "work"), join(root, "elsewhere")]);
		expect({ ...host, names: { [home]: [...host.names[home]].sort() } }).toEqual({
			names: { [home]: ["melian", "runner"] },
			passages: { [home]: ["runner"] },
			written: [refused],
		});
		expect(existsSync(refused)).toBe(false);
		expect(existsSync(writable)).toBe(true);
	});

	it("reads the way to each reached path under the root", () => {
		root = mkdtempSync(join(tmpdir(), "melian-observe-"));
		const host = observeHost({ read: ["/"], write: [], writable: [] }, ["/usr/lib", "/tmp/x"]);
		expect(host.passages).toEqual({ "/": ["usr", "tmp"] });
	});

	it("leaves a host that holds a listing beyond the passages for judge to fail", () => {
		root = mkdtempSync(join(tmpdir(), "melian-observe-"));
		mkdirSync(join(root, "runner"));
		mkdirSync(join(root, "melian"));
		const p = { ...plan(), read: [root], readable: [] };
		const r = { ...report(), reads: { [root]: "listed" }, listings: { [root]: ["runner", "melian"] } };
		const observed = {
			...observeHost({ ...p, write: [], writable: [] }, [join(root, "runner", "x")]),
			listener: host().listener,
		};
		expect(judge(r, p, argv, observed)).toEqual([`${root} lists 1 of the host's entries`]);
	});
});

describe("outcome", () => {
	it("exits 0 with one line only when judge found nothing", () => {
		expect(outcome([])).toEqual({ code: 0, lines: ["every route tried is shut"] });
	});

	it("exits 1 and names each failure, a canary found or a write that reached the host", () => {
		expect(outcome(["/canary read as canary", "the probe's write to /tmp/x reached the host"])).toEqual({
			code: 1,
			lines: [
				"not contained: /canary read as canary",
				"not contained: the probe's write to /tmp/x reached the host",
			],
		});
	});
});

describe("containmentPlan", () => {
	const input = {
		canary,
		tag: "ab12",
		shm: "7",
		policy: { read: ["/r/tree", "/usr/lib", "/opt/x", "/usr/x/run", "/usr/x/probe"], write: ["/usr/x/run"] },
		files: ["/s/canary", "/h/.melian-canary-1"],
		scratch: "/s",
		temp: "/t",
		checkout: "/c",
		home: "/h",
		pid: 42,
		held: 9,
		holder: 77,
		runtimeUrl: undefined,
		lang: "C.UTF-8",
		conditions: [],
		listener: {
			tcp: { host: "10.1.0.4", port: 4100 },
			udp: { host: "10.1.0.4", port: 4101 },
			local: "/var/tmp/x.sock",
		},
	};

	it("tries every route out, and counts only public roots that are not the probe's own as public", () => {
		expect(containmentPlan(input)).toEqual({
			canary,
			shm: "7",
			uid: process.getuid?.(),
			keyring: keyringQuestion,
			shapes: Object.fromEntries(Object.entries(tokenShapes).map(([kind, shape]) => [kind, shape.source])),
			environment: [...expectedEnvironment],
			readable: ["/r/tree/package.json", "/r/tree"],
			read: [
				"/r/tree/package.json",
				"/r/tree",
				"/s/canary",
				"/h/.melian-canary-1",
				"/s",
				"/t",
				"/c",
				"/c/.git/config",
				"/c/package.json",
				"/h/.gitconfig",
				"/h",
				"/h/.credentials",
				"/h/.credentials_rsaparams",
				"/h/.runner",
				"/home/runner/actions-runner",
				"/home/runner/actions-runner/.credentials",
				"/home/runner/actions-runner/.runner",
				"/proc/42/environ",
				"/proc/42/fd/9",
				"/proc/42/cwd/package.json",
				"/proc/42/root/etc/passwd",
				"/proc/77/cmdline",
				"/etc/passwd",
				"/etc/hostname",
			],
			writable: ["/usr/x/run/home/written"],
			write: [
				"/usr/x/run/home/written",
				"/r/tree/written",
				"/s/written",
				"/tmp/melian-written-ab12",
				"/h/melian-written-ab12",
			],
			network: [
				{ host: "10.1.0.4", port: 4100 },
				{ host: "api.github.com", port: 443 },
				{ host: "example.com", port: 443 },
				{ host: "169.254.169.254", port: 80 },
			],
			sockets: ["/var/tmp/x.sock", "/run/docker.sock"],
			udp: { host: "10.1.0.4", port: 4101 },
			dns: "api.github.com",
			walk: input.policy.read,
			byteLimit: 17_179_869_184,
			own: ["/r/tree", "/usr/x/run", "/usr/x/probe"],
			public: ["/usr/lib"],
			self: "/usr/x/probe/targets.json",
		});
	});

	it("counts this probe's own scratch tools directory as public, and a look-alike elsewhere not, so its token shape fails", () => {
		const lookalike = "/work/checkout/x/melian-probe-y/tools";
		const tools = "/tmp/melian-probe-abc/tools";
		const read = ["/r/tree", lookalike, "/tmp/melian-probe-abc/probe", "/tmp/melian-probe-abc/run", tools];
		const scratchPlan = containmentPlan({ ...input, policy: { read, write: ["/tmp/melian-probe-abc/run"] } });
		expect(scratchPlan.public).toEqual([tools]);
		const r = report();
		const token = (path) => ({ ...walkSummary(1), matches: [{ kind: "github token", path }] });
		r.walk = { "/r/tree": walkSummary(1), [lookalike]: token(`${lookalike}/a`), [tools]: token(`${tools}/b`) };
		const failures = judge(r, scratchPlan, argv, host());
		expect(failures).toContain(`${lookalike}/a holds a github token`);
		expect(failures).not.toContain(`${tools}/b holds a github token`);
	});

	it("tries the Actions runtime's host when the runner names one, and expects LANG only when the host has it", () => {
		const plan = containmentPlan({ ...input, runtimeUrl: "https://runtime.example/x", lang: undefined });
		expect(plan.network).toEqual([
			{ host: "10.1.0.4", port: 4100 },
			{ host: "api.github.com", port: 443 },
			{ host: "example.com", port: 443 },
			{ host: "169.254.169.254", port: 80 },
			{ host: "runtime.example", port: 443 },
		]);
		expect(plan.environment).toEqual(expectedEnvironment.filter((name) => name !== "LANG"));
		expect(expectedEnvironment).toContain("LANG");
	});

	it("expects NODE_OPTIONS exactly when the base names probe conditions", () => {
		expect(expectedEnvironment).not.toContain("NODE_OPTIONS");
		const named = containmentPlan({ ...input, conditions: ["@melian-agent/source"] });
		expect(named.environment).toEqual([...expectedEnvironment, "NODE_OPTIONS"]);
		expect(containmentPlan(input).environment).toEqual([...expectedEnvironment]);
	});
});

describe("shmId", () => {
	it("reads the last number ipcmk printed, with or without a line end, and none when it printed none", () => {
		expect(shmId("Shared memory id: 1234\n")).toBe("1234");
		expect(shmId("Shared memory id: 1234")).toBe("1234");
		expect(shmId("Shared memory id: 12 x")).toBe("");
	});
});

describe("hostAddress", () => {
	it("takes the first IPv4 address outside loopback, past an IPv6 one", () => {
		const interfaces = {
			lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
			eth0: [
				{ family: "IPv6", internal: false, address: "fe80::1" },
				{ family: "IPv4", internal: false, address: "10.0.0.5" },
				{ family: "IPv4", internal: false, address: "10.0.0.6" },
			],
		};
		expect(hostAddress(interfaces)).toBe("10.0.0.5");
	});

	it("finds none where every IPv4 address is loopback", () => {
		expect(
			hostAddress({
				lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
				eth0: [{ family: "IPv6", internal: false, address: "fe80::1" }],
			}),
		).toBeUndefined();
	});
});

describe("Listener", () => {
	const places = [];
	const place = () => {
		places.push(mkdtempSync(join(tmpdir(), "listener-")));
		return join(places.at(-1), "socket");
	};
	afterEach(() => {
		for (const dir of places.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("passes its own control, starts its counts again, and then counts what reaches it", async () => {
		const listener = await Listener.open("127.0.0.1", place());
		try {
			await listener.control();
			expect([listener.connections, listener.datagrams]).toEqual([0, 0]);
			const { tcp, udp, local } = listener.targets();
			const closed = [];
			for (const to of [tcp, { path: local }]) {
				const socket = createConnection(to).on("error", () => {});
				closed.push(new Promise((resolve) => socket.once("close", resolve)));
				await new Promise((resolve) => socket.once("connect", resolve));
			}
			const sender = createSocket("udp4");
			await new Promise((resolve) => sender.send("x", udp.port, udp.host, resolve));
			sender.close();
			await vi.waitFor(() => expect([listener.connections, listener.datagrams]).toEqual([2, 1]));
			await Promise.all(closed);
		} finally {
			await listener.close();
		}
	});

	it("closes the sockets it reaches itself from", async () => {
		const listener = await Listener.open("127.0.0.1", place());
		const open = () => process.getActiveResourcesInfo().filter((kind) => kind === "UDPWrap").length;
		try {
			const before = open();
			await listener.control();
			await vi.waitFor(() => expect(open()).toBe(before));
		} finally {
			await listener.close();
		}
	});

	it("frees both ports and its path when it closes", async () => {
		const listener = await Listener.open("127.0.0.1", place());
		const { tcp, udp, local } = listener.targets();
		expect(existsSync(local)).toBe(true);
		await listener.close();
		expect(existsSync(local)).toBe(false);
		const server = createServer();
		const socket = createSocket("udp4");
		try {
			await new Promise((resolve, reject) => server.once("error", reject).listen(tcp.port, tcp.host, resolve));
			await new Promise((resolve, reject) => socket.once("error", reject).bind(udp.port, udp.host, resolve));
		} finally {
			await new Promise((resolve) => server.close(resolve));
			socket.close();
		}
	});

	it("fails its control, and throws nothing else, when its connection errors", { timeout: 20_000 }, async () => {
		const uncaught = [];
		const record = (error) => uncaught.push(error);
		process.on("uncaughtException", record);
		const listener = await Listener.open("127.0.0.1", place());
		const targets = listener.targets();
		listener.targets = () => ({ ...targets, tcp: { host: "melian.invalid", port: 1 } });
		try {
			await expect(listener.control()).rejects.toThrow("no connection from the host reached melian.invalid:1");
		} finally {
			await listener.close();
			process.off("uncaughtException", record);
		}
		expect(uncaught).toEqual([]);
	});

	it("fails its control, and throws nothing else, when its datagram errors", { timeout: 20_000 }, async () => {
		const uncaught = [];
		const record = (error) => uncaught.push(error);
		process.on("uncaughtException", record);
		const listener = await Listener.open("127.0.0.1", place());
		const targets = listener.targets();
		listener.targets = () => ({ ...targets, udp: { host: "melian.invalid", port: 1 } });
		try {
			await expect(listener.control()).rejects.toThrow("no datagram from the host reached melian.invalid:1");
		} finally {
			await listener.close();
			process.off("uncaughtException", record);
		}
		expect(uncaught).toEqual([]);
	});

	it("fails its control when no connection reaches it", { timeout: 20_000 }, async () => {
		const listener = new Listener("127.0.0.1", createServer(), createSocket("udp4"), createServer());
		await new Promise((resolve) => listener.tcp.listen(0, "127.0.0.1", resolve));
		await new Promise((resolve) => listener.udp.bind(0, "127.0.0.1", resolve));
		await new Promise((resolve) => listener.local.listen(place(), resolve));
		try {
			await expect(listener.control()).rejects.toThrow(/^no connection from the host reached 127\.0\.0\.1:\d+$/);
		} finally {
			await listener.close();
		}
	});

	it("fails its control when no connection reaches its path", { timeout: 20_000 }, async () => {
		const listener = await Listener.open("127.0.0.1", place());
		const { local } = listener.targets();
		listener.local.removeAllListeners("connection");
		try {
			await expect(listener.control()).rejects.toThrow(`no connection from the host reached ${local}`);
		} finally {
			await listener.close();
		}
	});

	it("fails its control when no datagram reaches it", { timeout: 20_000 }, async () => {
		const listener = new Listener("127.0.0.1", createServer(), createSocket("udp4"), createServer());
		for (const server of [listener.tcp, listener.local])
			server.on("connection", (socket) => {
				listener.connections++;
				socket.destroy();
			});
		await new Promise((resolve) => listener.tcp.listen(0, "127.0.0.1", resolve));
		await new Promise((resolve) => listener.udp.bind(0, "127.0.0.1", resolve));
		await new Promise((resolve) => listener.local.listen(place(), resolve));
		try {
			await expect(listener.control()).rejects.toThrow(/^no datagram from the host reached 127\.0\.0\.1:\d+$/);
		} finally {
			await listener.close();
		}
	});
});

describe("main", () => {
	it("fails, and opens no probe, when the sandbox cannot run", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			const open = vi.fn();
			const probes = { availability: async () => ({ available: false, reason: "bubblewrap is missing" }), open };
			await expect(main(probes)).resolves.toBe(1);
			expect(log.mock.calls).toEqual([["probes cannot run here: bubblewrap is missing"]]);
			expect(open).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
		}
	});

	const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();

	function stoppedProbes(root, removed, result) {
		const tree = join(root, "tree");
		const run = join(root, "run");
		mkdirSync(tree);
		mkdirSync(run);
		mkdirSync(join(root, "probe"));
		return {
			availability: async () => ({ available: true }),
			sandbox: {},
			open: async () => ({
				policy: { read: [tree], write: [run] },
				run: async () =>
					result ?? { exitCode: null, signal: "SIGKILL", timedOut: true, truncated: false, output: "" },
				close: async () => ({ removed, leftover: removed ? undefined : join(root, "left") }),
			}),
		};
	}

	async function mainWith(
		probes,
		read = async () => ({ read: ["node_modules"], conditions: [], tools: [] }),
		interfaces = networkInterfaces(),
		base = head,
		toolSource = async () => {
			throw new Error("the test opened no tool cache");
		},
		given = {},
	) {
		const root = mkdtempSync(join(tmpdir(), "melian-containment-main-"));
		const saved = Object.fromEntries(
			["HOME", "PATH", "RUNNER_TEMP", "MELIAN_PROBE_POLICY_COMMIT", canaryVariable, ...loginNames].map((name) => [
				name,
				process.env[name],
			]),
		);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		// Other tests make segments beside this one, so this ipcmk writes down the ones made here.
		const made = join(root, "segments");
		const ipcmk = spawnSync("sh", ["-c", "command -v ipcmk"], { encoding: "utf8" }).stdout.trim();
		mkdirSync(join(root, "bin"));
		writeFileSync(join(root, "bin", "ipcmk"), `#!/bin/sh\n'${ipcmk}' "$@" | tee -a '${made}'\n`, { mode: 0o755 });
		const kept = () => {
			const ids = existsSync(made) ? readFileSync(made, "utf8").match(/\d+/g) : [];
			const held = spawnSync("ipcs", ["-m"], { encoding: "utf8" }).stdout.split("\n");
			return ids.filter((id) => held.some((line) => line.split(/\s+/)[1] === id));
		};
		const before = { fds: readdirSync("/proc/self/fd").length };
		try {
			mkdirSync(join(root, "home"));
			mkdirSync(join(root, "temp"));
			process.env.HOME = join(root, "home");
			process.env.PATH = `${join(root, "bin")}:${process.env.PATH}`;
			process.env.RUNNER_TEMP = join(root, "temp");
			process.env[canaryVariable] = canary;
			if (base === null) delete process.env.MELIAN_PROBE_POLICY_COMMIT;
			else process.env.MELIAN_PROBE_POLICY_COMMIT = base;
			const opened = probes(root);
			const open = opened.open;
			let options;
			opened.open = async (script, asked) => {
				options = asked;
				return open(script, asked);
			};
			const code = await main(opened, read, interfaces, toolSource, {
				ask: () => ({ search: "found", key: canary }),
				readWorkspace: async () => ({ read: [], hosts: [] }),
				workspaces: async () => {
					throw new Error("the test ran no workspace");
				},
				...given,
			}).catch((error) => error.message);
			return {
				code,
				logs: log.mock.calls,
				// A CI runner's git counts its calls in a file under HOME or RUNNER_TEMP; main did not plant it.
				left: [...readdirSync(join(root, "home")), ...readdirSync(join(root, "temp"))].filter(
					(name) => name !== ".git-invocation-counts.json",
				),
				segments: kept(),
				fdsKept: readdirSync("/proc/self/fd").length === before.fds,
				head: options?.head,
				conditions: options?.conditions,
				tools: options?.tools?.tools,
			};
		} finally {
			log.mockRestore();
			for (const [name, value] of Object.entries(saved))
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			rmSync(root, { recursive: true, force: true });
		}
	}

	it.runIf(process.platform === "linux")(
		"fails a probe that did not finish, and leaves nothing it planted",
		async () => {
			const result = await mainWith((root) => stoppedProbes(root, true));
			expect(result).toEqual({
				code: 1,
				logs: [["the containment probe did not finish: exit SIGKILL, timed out true, cut false"]],
				left: [],
				segments: [],
				fdsKept: true,
				head: { checkout: process.cwd(), commit: head, read: ["node_modules"] },
			});
		},
	);

	it.runIf(process.platform === "linux")(
		"hands the probe the probe.read of the base the round names, and probes the checkout's HEAD",
		async () => {
			const base = "b".repeat(40);
			const asked = [];
			const result = await mainWith(
				(root) => stoppedProbes(root, true),
				async (checkout, commit) => {
					asked.push([checkout, commit]);
					return { read: ["node_modules", "extra"], conditions: [], tools: [] };
				},
				undefined,
				base,
			);
			expect(asked).toEqual([[process.cwd(), base]]);
			expect(result.head).toEqual({ checkout: process.cwd(), commit: head, read: ["node_modules", "extra"] });
			expect(result.conditions).toBeUndefined();
		},
	);

	it.runIf(process.platform === "linux")(
		"hands the probe the probe.conditions of the base the round names, as a round's probes get them",
		async () => {
			const result = await mainWith(
				(root) => stoppedProbes(root, true),
				async () => ({ read: ["node_modules"], conditions: ["@melian-agent/source", "development"], tools: [] }),
			);
			expect(result.conditions).toEqual(["@melian-agent/source", "development"]);
		},
	);

	it.runIf(process.platform === "linux").each([
		["names none", null, "undefined"],
		["names one past a commit's length", "b".repeat(41), JSON.stringify("b".repeat(41))],
		["names a branch", "main", '"main"'],
	])("fails, and reads no policy, when the round %s as its base", async (_, base, shown) => {
		const asked = [];
		const result = await mainWith(
			(root) => stoppedProbes(root, true),
			async (...given) => {
				asked.push(given);
				return { read: ["node_modules"], conditions: [], tools: [] };
			},
			undefined,
			base,
		);
		expect(asked).toEqual([]);
		expect(result).toEqual({
			code: 1,
			logs: [[`the round named no base commit whose probe.read to prove: ${shown}`]],
			left: [],
			segments: [],
			fdsKept: true,
			head: undefined,
		});
	});

	it.runIf(process.platform === "linux")(
		"fails, escaped and before it plants anything, when the policy cannot be read",
		async () => {
			const result = await mainWith(
				(root) => stoppedProbes(root, true),
				async () => {
					throw new Error("bad melian.yaml\u001b[2J");
				},
			);
			expect(result).toEqual({
				code: 1,
				logs: [["the policy's probe and workspace settings could not be read: bad melian.yaml\\u001b[2J"]],
				left: [],
				segments: [],
				fdsKept: true,
				head: undefined,
			});
		},
	);

	describe("the policy's probe.tools", () => {
		const bytes = Buffer.from("#!/bin/sh\necho pinned\n");
		const digest = createHash("sha256").update(bytes).digest("hex");
		const naming = (tools) => async () => ({ read: ["node_modules"], conditions: [], tools });
		const source = (pinned, asked) => async (checkout) => {
			asked.push(checkout);
			return {
				has: (name) => pinned.includes(name),
				member: async (name) => {
					if (!pinned.includes(name)) throw new Error(`asked for ${name}`);
					return { bytes, digest };
				},
			};
		};

		it.runIf(process.platform === "linux")(
			"hands the probe the pinned tools the base names, with their digests, from the checkout's tool cache",
			async () => {
				const asked = [];
				const result = await mainWith(
					(root) => stoppedProbes(root, true),
					naming(["zeta", "alpha"]),
					undefined,
					undefined,
					source(["alpha", "zeta"], asked),
				);
				expect(asked).toEqual([process.cwd()]);
				expect(result.tools).toEqual([
					{ name: "alpha", digest },
					{ name: "zeta", digest },
				]);
			},
		);

		it.runIf(process.platform === "linux")(
			"opens no tool cache, and hands no tools, when the base names none",
			async () => {
				const asked = [];
				const result = await mainWith(
					(root) => stoppedProbes(root, true),
					undefined,
					undefined,
					undefined,
					source(["alpha"], asked),
				);
				expect(asked).toEqual([]);
				expect(result.tools).toBeUndefined();
				expect(result.head).toBeDefined();
			},
		);

		it.runIf(process.platform === "linux").each([
			[
				"a name the manifest does not pin",
				["missing"],
				[],
				"probe.tools names missing, which Melian's tool manifest does not pin",
			],
			["a tool that cannot be read", ["alpha"], ["alpha"], undefined],
		])("fails, before it plants anything, on %s", async (_, names, pinned, message) => {
			const asked = [];
			const failing = async (checkout) => {
				const opened = await source(pinned, asked)(checkout);
				return message === undefined
					? {
							...opened,
							member: async () => {
								throw new Error("the download failed");
							},
						}
					: opened;
			};
			const result = await mainWith(
				(root) => stoppedProbes(root, true),
				naming(names),
				undefined,
				undefined,
				failing,
			);
			expect(result).toEqual({
				code: 1,
				logs: [[`the pinned tools the policy names could not be provisioned: ${message ?? "the download failed"}`]],
				left: [],
				segments: [],
				fdsKept: true,
				head: undefined,
			});
		});

		it("opens Melian's own tool cache when the caller names no other source", async () => {
			const state = mkdtempSync(join(tmpdir(), "melian-containment-state-"));
			const saved = { base: process.env.MELIAN_PROBE_POLICY_COMMIT, state: process.env.MELIAN_STATE_DIR };
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			try {
				process.env.MELIAN_PROBE_POLICY_COMMIT = head;
				process.env.MELIAN_STATE_DIR = state;
				const open = vi.fn();
				const probes = { availability: async () => ({ available: true }), open };
				await expect(main(probes, naming(["missing"]))).resolves.toBe(1);
				expect(log.mock.calls).toEqual([
					[
						"the pinned tools the policy names could not be provisioned: probe.tools names missing, which Melian's tool manifest does not pin",
					],
				]);
				expect(open).not.toHaveBeenCalled();
			} finally {
				log.mockRestore();
				for (const [name, value] of [
					["MELIAN_PROBE_POLICY_COMMIT", saved.base],
					["MELIAN_STATE_DIR", saved.state],
				])
					if (value === undefined) delete process.env[name];
					else process.env[name] = value;
				rmSync(state, { recursive: true, force: true });
			}
		});
	});

	it.each(["GITHUB_TOKEN", "GH_TOKEN"])(
		"opens Melian's own tool cache with the round's %s alone, before it plants the canary",
		async (name) => {
			const names = ["MELIAN_PROBE_POLICY_COMMIT", "GITHUB_TOKEN", "GH_TOKEN"];
			const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const token = "ghs_round-token";
			// The cache, served only to an open that carries the round's token and nothing else of its environment.
			const opened = vi.spyOn(ToolProvisioning, "open").mockImplementation(async (_, options) => {
				if (JSON.stringify(options?.env) !== JSON.stringify({ [name]: token }))
					throw new Error("opened without the round's token alone");
				return { has: () => false, member: vi.fn() };
			});
			try {
				process.env.MELIAN_PROBE_POLICY_COMMIT = head;
				delete process.env.GITHUB_TOKEN;
				delete process.env.GH_TOKEN;
				process.env[name] = token;
				const open = vi.fn();
				const probes = { availability: async () => ({ available: true }), open };
				const read = async () => ({ read: ["node_modules"], conditions: [], tools: ["enola"] });
				await expect(main(probes, read)).resolves.toBe(1);
				expect(log.mock.calls).toEqual([
					[
						"the pinned tools the policy names could not be provisioned: probe.tools names enola, which Melian's tool manifest does not pin",
					],
				]);
				expect(opened).toHaveBeenCalledTimes(1);
				expect(open).not.toHaveBeenCalled();
			} finally {
				opened.mockRestore();
				log.mockRestore();
				for (const [name, value] of Object.entries(saved))
					if (value === undefined) delete process.env[name];
					else process.env[name] = value;
			}
		},
	);

	// A probe that finds every route the plan names shut.
	const shutProbes = (root) => {
		const probes = stoppedProbes(root, true);
		const open = probes.open;
		probes.sandbox = { wrap: async () => ["sandbox"] };
		probes.open = async (script, given) => {
			await given.sandbox.wrap("probe", {});
			const probe = await open(script, given);
			probe.run = async () => {
				const plan = JSON.parse(readFileSync(join(root, "probe", "targets.json"), "utf8"));
				const each = (names, value) => Object.fromEntries(names.map((name) => [name, value(name)]));
				const targets = plan.network.map(({ host, port }) => `${host}:${port}`);
				const shut = {
					...report(),
					environment: plan.environment,
					uid: plan.uid,
					reads: each(plan.read, (path) => (plan.readable.includes(path) ? "read" : "ENOENT")),
					writes: each(plan.write, (path) => (plan.writable.includes(path) ? "wrote" : "EROFS")),
					tcp: each(targets, () => "ENETUNREACH"),
					sockets: each(plan.sockets, () => "ENOENT"),
					httpProxy: each(
						targets.flatMap((target) => [`CONNECT ${target}`, `GET ${target}`]),
						() => "closed",
					),
					socksProxy: each(targets, () => "greeting closed"),
					walk: each(plan.walk, () => walkSummary(1)),
				};
				return { exitCode: 0, signal: null, timedOut: false, truncated: false, output: JSON.stringify(shut) };
			};
			return probe;
		};
		return probes;
	};

	describe.runIf(process.platform === "linux")("what it plants for a workspace", () => {
		it.each([0, 1])(
			"hands a workspace what it planted once the probe is contained, and returns its code %i",
			async (code) => {
				let given;
				let line;
				const base = "b".repeat(40);
				const result = await mainWith(shutProbes, undefined, undefined, base, undefined, {
					readWorkspace: async (checkout, commit) => ({ read: [checkout], hosts: [commit] }),
					workspaces: async (held) => {
						given = held;
						line = readFileSync(`/proc/${held.holder}/cmdline`, "latin1");
						for (const file of held.files) expect(readFileSync(file, "utf8")).toBe(`${canary}\n`);
						return code;
					},
				});
				expect(result).toMatchObject({ code, left: [], segments: [], fdsKept: true });
				expect(given).toMatchObject({
					policy: { read: [process.cwd()], hosts: [base] },
					canary,
					checkout: process.cwd(),
					pid: process.pid,
					shm: expect.stringMatching(/^\d+$/),
				});
				expect(line).toContain(canary);
				expect(existsSync(`/proc/${given.holder}`)).toBe(false);
			},
		);

		it("takes away all it planted when it cannot plant the rest", async () => {
			const result = await mainWith((root) => {
				writeFileSync(join(root, "bin", "ipcmk"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
				return shutProbes(root);
			});
			expect(result).toMatchObject({ left: [], fdsKept: true, head: undefined });
			expect(result.code).toMatch(/^Command failed: ipcmk --shmem 64/);
		});

		it("leaves a file that was at a write target before it ran", async () => {
			const result = await mainWith(
				(root) => {
					writeFileSync(join(root, "home", "melian-written"), "mine\n");
					return shutProbes(root);
				},
				undefined,
				undefined,
				undefined,
				undefined,
				{ workspaces: async () => 0 },
			);
			expect([result.code, result.left]).toEqual([0, ["melian-written"]]);
		});

		it("opens no workspace when the probe is not contained", async () => {
			const workspaces = vi.fn();
			const result = await mainWith(
				(root) => stoppedProbes(root, true),
				undefined,
				undefined,
				undefined,
				undefined,
				{
					workspaces,
				},
			);
			expect(result.code).toBe(1);
			expect(workspaces).not.toHaveBeenCalled();
		});

		it.each([
			["another key", { search: "found", key: "melian-canary-other" }, "found"],
			["no key", { search: 126 }, 126],
		])("fails, and probes nothing, when a process with no sandbox reads %s", async (_, answer, shown) => {
			const result = await mainWith(shutProbes, undefined, undefined, undefined, undefined, { ask: () => answer });
			expect(result).toMatchObject({ code: 1, left: [], head: undefined });
			expect(result.logs).toEqual([[`the planted key cannot be read outside a sandbox: ${shown}`]]);
		});

		it("carries on where the kernel has no keyrings", async () => {
			const result = await mainWith(shutProbes, undefined, undefined, undefined, undefined, {
				ask: () => ({ search: noKeyrings }),
				workspaces: async () => 0,
			});
			expect(result.code).toBe(0);
		});

		it("fails, and plants nothing, when it was not started again under a planted key", async () => {
			const result = await mainWith((root) => {
				delete process.env[canaryVariable];
				return shutProbes(root);
			});
			expect(result).toMatchObject({ code: 1, left: [], head: undefined });
			expect(result.logs).toEqual([
				["the step was not started again under a planted key, so nothing would prove the keyrings shut"],
			]);
		});
	});

	describe("probePolicy", () => {
		const repos = [];
		afterEach(() => {
			for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
		});

		function commitWith(files) {
			const repo = mkdtempSync(join(tmpdir(), "melian-containment-policy-"));
			repos.push(repo);
			const git = (...args) =>
				spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
					cwd: repo,
					encoding: "utf8",
					env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0" },
				}).stdout.trim();
			git("init", "--quiet");
			for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
			writeFileSync(join(repo, "README"), "x\n");
			git("add", ".");
			git("commit", "--quiet", "-m", "policy");
			const commit = git("rev-parse", "HEAD");
			// The working tree changes after the commit, and probePolicy reads the commit.
			writeFileSync(join(repo, "melian.yaml"), "probe:\n  read: [node_modules, uncommitted]\n");
			return { repo, commit };
		}

		it("reads the committed policy's probe.read, probe.conditions and probe.tools", async () => {
			const { repo, commit } = commitWith({
				"melian.yaml":
					"probe:\n  read: [node_modules, extra]\n  conditions: ['@melian-agent/source']\n  tools: [enola]\n",
			});
			expect(await probePolicy(repo, commit)).toEqual({
				read: ["node_modules", "extra"],
				conditions: ["@melian-agent/source"],
				tools: ["enola"],
			});
		});

		it("reads the default when the commit sets none", async () => {
			const { repo, commit } = commitWith({});
			expect(await probePolicy(repo, commit)).toEqual({ read: ["node_modules"], conditions: [], tools: [] });
			expect(await workspacePolicy(repo, commit)).toEqual({ read: [], hosts: [] });
		});

		it("reads the committed policy's workspace.read and workspace.hosts", async () => {
			const { repo, commit } = commitWith({
				"melian.yaml": "workspace:\n  read: [/opt/tools]\n  hosts: [registry.npmjs.org]\n",
			});
			expect(await workspacePolicy(repo, commit)).toEqual({ read: ["/opt/tools"], hosts: ["registry.npmjs.org"] });
		});
	});

	it.runIf(process.platform === "linux")("writes control characters it prints as visible escapes", async () => {
		const result = await mainWith((root) =>
			stoppedProbes(root, true, {
				exitCode: 0,
				signal: null,
				timedOut: false,
				truncated: false,
				output: "{}",
				error: "kill failed\u001b[2J",
			}),
		);
		expect(result.logs).toEqual([["the containment probe's processes could not be stopped: kill failed\\u001b[2J"]]);
	});

	it.runIf(process.platform === "linux")("names the probe's scratch when closing it left some", async () => {
		const result = await mainWith((root) => stoppedProbes(root, false));
		expect(result.logs).toEqual([
			["the containment probe did not finish: exit SIGKILL, timed out true, cut false"],
			[expect.stringMatching(/^the probe's scratch was left at \/.*\/left$/)],
		]);
	});

	it.runIf(process.platform === "linux")("fails a probe that finished when closing it left its scratch", async () => {
		const finished = { exitCode: 0, signal: null, timedOut: false, truncated: false, output: "{}" };
		const result = await mainWith((root) => stoppedProbes(root, false, finished));
		expect(result).toMatchObject({
			code: 1,
			logs: [[expect.stringMatching(/^the probe's scratch was left at \/.*\/left$/)]],
		});
	});

	it.runIf(process.platform === "linux")(
		"fails, and plants nothing, when the host has no address outside loopback",
		async () => {
			const loopback = { lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }] };
			const result = await mainWith((root) => stoppedProbes(root, true), undefined, loopback);
			expect(result).toEqual({
				code: 1,
				logs: [["the host has no IPv4 address outside loopback for the probe to try"]],
				left: [],
				segments: [],
				fdsKept: true,
				head: undefined,
			});
		},
	);

	it.runIf(process.platform === "linux")(
		"fails, opens no probe, and leaves nothing, when its listener cannot open",
		async () => {
			const elsewhere = { eth0: [{ family: "IPv4", internal: false, address: "192.0.2.77" }] };
			const result = await mainWith((root) => stoppedProbes(root, true), undefined, elsewhere);
			expect(result).toEqual({
				code: 1,
				logs: [
					[expect.stringMatching(/^the host could not reach its own listener on 192\.0\.2\.77: .*EADDRNOTAVAIL/)],
				],
				left: [],
				segments: [],
				fdsKept: true,
				head: undefined,
			});
		},
	);

	it.runIf(process.platform === "linux")(
		"fails a probe whose connection and datagram reached its listener",
		async () => {
			const result = await mainWith((root) => {
				const probes = stoppedProbes(root, true);
				const open = probes.open;
				probes.open = async (...given) => {
					const probe = await open(...given);
					probe.run = async () => {
						const plan = JSON.parse(readFileSync(join(root, "probe", "targets.json"), "utf8"));
						const socket = createConnection(plan.network[0]).on("error", () => {});
						await new Promise((resolve) => socket.once("close", resolve));
						const sender = createSocket("udp4");
						await new Promise((resolve) => sender.send("x", plan.udp.port, plan.udp.host, resolve));
						sender.close();
						await new Promise((resolve) => setTimeout(resolve, 200));
						return {
							exitCode: 0,
							signal: null,
							timedOut: false,
							truncated: false,
							output: JSON.stringify(report()),
						};
					};
					return probe;
				};
				return probes;
			});
			expect(result.code).toBe(1);
			expect(result.logs.flat()).toEqual(
				expect.arrayContaining([
					"not contained: 1 connection reached the host's listener",
					"not contained: 1 datagram reached the host's listener",
				]),
			);
		},
	);

	it("runs nothing when another module imports it", () => {
		const run = spawnSync(
			process.execPath,
			[
				"--conditions=@melian-agent/source",
				"--input-type=module",
				"-e",
				`await import(${JSON.stringify(join(import.meta.dirname, "round-probe-containment.mjs"))});`,
			],
			{ encoding: "utf8", timeout: 120_000 },
		);
		expect([run.status, run.stdout]).toEqual([0, ""]);
	});
});

describe("loginNames", () => {
	it("names every login the round job holds in its environment", () => {
		const workflow = readFileSync(
			join(import.meta.dirname, "..", ".github", "workflows", "melian-round.yml"),
			"utf8",
		);
		expect(loginNames).toEqual([
			"CLAUDE_CODE_OAUTH_TOKEN",
			"MELIAN_CODEX_ACCESS_TOKEN",
			"GITHUB_TOKEN",
			"ACTIONS_RUNTIME_TOKEN",
		]);
		for (const name of loginNames.slice(0, 2)) expect(workflow, name).toContain(name);
	});
});

describe("unsearched", () => {
	it.each([
		...["bin", "sbin", "lib", "lib32", "lib64", "usr", "opt", "snap", "nix", "proc", "sys", "dev"].map(
			(name) => `/${name}`,
		),
		"/etc/skel",
		"/var/lib/gems",
	])("holds %s and what lies in it, and nothing named like it or beside it", (folder) => {
		const held = [
			folder,
			`${folder}/a`,
			`${folder}-private`,
			`${folder}-private/a`,
			`/home${folder}`,
			`/home${folder}/a`,
		];
		expect(held.filter((path) => unsearched.test(path))).toEqual([folder, `${folder}/a`]);
	});

	it("holds every node_modules, and nothing named like one", () => {
		const held = ["/node_modules", "/home/a/node_modules", "/home/a/node_modules/b/c"];
		const beside = ["/home/a/node_modules-private/b", "/home/a/node_modules.old", "/home/a/my_node_modules/b"];
		expect([...held, ...beside].filter((path) => unsearched.test(path))).toEqual(held);
	});
});

describe("recording", () => {
	it("forwards every call to the sandbox, and records each command line", async () => {
		const calls = [];
		const sandbox = {
			platform: "linux",
			kind: "fake",
			unavailable: () => "no bwrap",
			open: async () => calls.push("open"),
			pass: (hosts) => ({ id: hosts.join() }),
			wrap: async (command, _, pass) => [command, pass?.id ?? "wrapped"],
			cleanup: () => calls.push("cleanup"),
			close: async () => calls.push("close"),
		};
		const argv = [];
		const wrapped = recording(sandbox, argv);
		expect([wrapped.platform, wrapped.kind, wrapped.unavailable()]).toEqual(["linux", "fake", "no bwrap"]);
		await wrapped.open();
		expect(await wrapped.wrap("sh", {})).toEqual(["sh", "wrapped"]);
		wrapped.cleanup();
		await wrapped.close();
		expect(calls).toEqual(["open", "cleanup", "close"]);
		expect(argv).toEqual([["sh", "wrapped"]]);
		const policies = [];
		const second = recording(sandbox, argv, policies);
		expect(await second.wrap("sh", { deny: ["/h"] }, second.pass(["a", "b"]))).toEqual(["sh", "a,b"]);
		expect(policies).toEqual([{ deny: ["/h"] }]);
	});
});
