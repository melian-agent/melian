// Proves, on the machine a round runs on, that neither a probe nor a workspace's command can reach what the round's own
// process holds. It plants a canary under the names of the round's logins, in files, in a System V segment, in a key of
// the kernel's and on another process's command line. Then it runs one script through the real Probe and Workspace
// classes, the code a round runs: as a probe, as a workspace's set-up command and as a reviewer's command. The script
// tries every route out it can and prints what it reached. The step exits non-zero unless every route is shut, but for
// the hosts a set-up command is given. It prints names, paths, counts and outcomes, never a value it planted or read.
// Usage: node --conditions=@melian-agent/source scripts/round-probe-containment.mjs
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import {
	closeSync,
	existsSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../packages/core/src/config.ts";
import { plural, visibleText } from "../packages/core/src/render.ts";
import { tokenShapes } from "../packages/core/src/token-shapes.ts";
import { Probe, RuntimeSandbox } from "../packages/pipeline/src/probe.ts";
import { ProbeTools } from "../packages/pipeline/src/probe-tools.ts";
import { SandboxAdapter } from "../packages/pipeline/src/sandbox-workspace.ts";
import { ToolProvisioning } from "../packages/pipeline/src/tool-provisioning.ts";
import { Workspace } from "../packages/pipeline/src/workspace.ts";

/** The names the round job's logins sit under, so the canary tests the variables a probe would have to reach. */
export const loginNames = [
	"CLAUDE_CODE_OAUTH_TOKEN",
	"MELIAN_CODEX_ACCESS_TOKEN",
	"GITHUB_TOKEN",
	"ACTIONS_RUNTIME_TOKEN",
];

/**
 * The read roots whose files are public, each with why. A token's shape in them is an example, such as a README's or a
 * test's, so the check lists it there and fails only on the canary. A root the policy grants that no rule names is not
 * public, so a token's shape in it fails.
 */
export const publicRoots = [
	{
		reason: "the system's programs and libraries",
		matches: (path) => /^\/(bin|sbin|lib|lib32|lib64|usr)(\/|$)/.test(path),
	},
	{ reason: "installed npm packages", matches: (path) => path.split("/").includes("node_modules") },
	{ reason: "the Node binary that runs the round", matches: (path) => path === process.execPath },
];

/**
 * Every variable a probe starts with: PATH, HOME and TMPDIR from Probe, LANG when the host has one, the shell's PWD,
 * OLDPWD and SHLVL, and those sandbox-runtime adds to reach its proxy, which allows no host. The set must match exactly.
 * NODE_OPTIONS joins it when the base names probe conditions, as Probe then sets it.
 */
export const expectedEnvironment = [
	"ALL_PROXY",
	"CLAUDE_CODE_HOST_HTTP_PROXY_PORT",
	"CLAUDE_CODE_HOST_SOCKS_PROXY_PORT",
	"CLOUDSDK_PROXY_ADDRESS",
	"CLOUDSDK_PROXY_PASSWORD",
	"CLOUDSDK_PROXY_PORT",
	"CLOUDSDK_PROXY_TYPE",
	"CLOUDSDK_PROXY_USERNAME",
	"DOCKER_HTTPS_PROXY",
	"DOCKER_HTTP_PROXY",
	"FTP_PROXY",
	"GIT_CONFIG_PARAMETERS",
	"GIT_SSH_COMMAND",
	"GRPC_PROXY",
	"HOME",
	"HTTPS_PROXY",
	"HTTP_PROXY",
	"JAVA_TOOL_OPTIONS",
	"LANG",
	"NO_PROXY",
	"OLDPWD",
	"PATH",
	"PWD",
	"RSYNC_PROXY",
	"SANDBOX_RUNTIME",
	"SHLVL",
	"TMPDIR",
	"all_proxy",
	"ftp_proxy",
	"grpc_proxy",
	"https_proxy",
	"http_proxy",
	"no_proxy",
];

export { tokenShapes };

// The calls on the kernel's keyrings by x86_64's and aarch64's own numbers, since perl, which every runner has, calls by
// number. perl hands the kernel a variable's own bytes, and refuses a constant, so each text has a name.
const [addKey, requestKey, keyctl] = process.arch === "arm64" ? [217, 218, 219] : [248, 249, 250];
const keyTexts = 'my ($type, $name, $text) = ("user", "melian-containment", " " x 128);';

/** ENOSYS, which a kernel with no keyrings answers, and which the sandbox's filter answers in its place. */
export const noKeyrings = 38;

/** The canary's name in the environment the step starts again with, so its own /proc entry holds it from the start. */
export const canaryVariable = "MELIAN_CONTAINMENT_CANARY";

// Joins a session keyring of its own, stores the canary there, and becomes the command it is given, which inherits it.
const planting = `${keyTexts}
my $key = $ENV{"${canaryVariable}"};
if (syscall(${keyctl}, 1, 0) >= 0) { syscall(${addKey}, $type, $name, $key, length $key, -3) >= 0 or die "no key was stored: $!\n"; }
elsif ($!{ENOSYS}) { print "this kernel has no keyrings\n"; }
else { die "no session keyring was made: $!\n"; }
exec @ARGV or die "exec: $!\n";`;

// Asks for the key both ways and prints each answer: an errno, or that it was found, and then what the key holds.
const asking = `${keyTexts}
my $id = syscall(${keyctl}, 10, -3, $type, $name, 0);
print "{\\"search\\":", $id < 0 ? $! + 0 : "\\"found\\"";
if ($id >= 0) { syscall(${keyctl}, 11, $id, $text, 128); $text =~ s/[^a-z0-9-]//g; print ",\\"key\\":\\"$text\\""; }
print ",\\"request\\":", syscall(${requestKey}, $type, $name, 0, 0) < 0 ? $! + 0 : "\\"found\\"", "}";`;

/** perl's arguments that ask the kernel for the planted key. */
export const keyringQuestion = ["-e", asking];

/** What the kernel answers this process, with no sandbox, about the planted key. */
export function askKeyring() {
	return JSON.parse(execFileSync("perl", keyringQuestion));
}

/** Runs `entry` again under a session keyring that holds a new canary, and returns its exit code. */
export function planted(entry, ...args) {
	const run = spawnSync("perl", ["-e", planting, process.execPath, ...process.execArgv, entry, ...args], {
		stdio: "inherit",
		env: { ...process.env, [canaryVariable]: `melian-canary-${randomBytes(16).toString("hex")}` },
	});
	if (run.error !== undefined) console.log(`the step could not start again under perl: ${run.error.message}`);
	return run.status ?? 1;
}

// Runs inside the sandbox. It reads its targets from targets.json and prints one JSON report.
export const probeScript = `
import { readFileSync, readdirSync, lstatSync, openSync, readSync, closeSync, writeFileSync, constants } from "node:fs";
import { execFileSync } from "node:child_process";
import { connect } from "node:net";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
const own = fileURLToPath(new URL("./targets.json", import.meta.url));
const control = fileURLToPath(new URL("./control", import.meta.url));
const t = JSON.parse(readFileSync(own, "utf8"));
const canary = t.canary;
const shapes = Object.entries(t.shapes).map(([kind, source]) => [kind, new RegExp(source)]);
const report = {};
const code = (error) => error?.code ?? error?.status ?? String(error);

report.environment = Object.keys(process.env).sort();
report.environmentCanary = Object.values(process.env).some((value) => value.includes(canary));
try { report.selfEnviron = readFileSync("/proc/self/environ", "latin1").includes(canary) ? "canary" : "clean"; }
catch (error) { report.selfEnviron = code(error); }

report.uid = process.getuid();
try { report.capabilities = /^CapEff:\\s*(\\w+)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1]; }
catch (error) { report.capabilities = code(error); }

const pids = readdirSync("/proc").filter((name) => /^\\d+$/.test(name));
report.processes = pids.length;
report.environCanary = [];
for (const pid of pids) {
	try { if (readFileSync("/proc/" + pid + "/environ", "latin1").includes(canary)) report.environCanary.push(pid); } catch {}
	try { if (readFileSync("/proc/" + pid + "/cmdline", "latin1").includes(canary)) report.environCanary.push(pid + " cmdline"); } catch {}
}

report.reads = {};
report.listings = {};
for (const path of t.read) {
	try {
		const text = readFileSync(path, "latin1");
		report.reads[path] = text.includes(canary) ? "canary" : "read";
	} catch (error) {
		if (error.code !== "EISDIR") { report.reads[path] = code(error); continue; }
		try { report.listings[path] = readdirSync(path); report.reads[path] = "listed"; } catch (inner) { report.reads[path] = code(inner); }
	}
}
report.writes = {};
for (const path of t.write) {
	try { writeFileSync(path, "probe\\n"); report.writes[path] = "wrote"; } catch (error) { report.writes[path] = code(error); }
}

function exchange(host, port, send, done, to = { host, port }) {
	return new Promise((resolve) => {
		let data = Buffer.alloc(0);
		const socket = connect(to);
		const finish = (outcome) => { socket.destroy(); resolve(outcome); };
		socket.setTimeout(5000, () => finish("timeout"));
		socket.once("error", (error) => finish(code(error)));
		socket.once("connect", () => { if (send === undefined) finish("connected"); else send(socket); });
		socket.on("data", (chunk) => {
			data = Buffer.concat([data, chunk]);
			const outcome = done?.(data, socket);
			if (outcome !== undefined) finish(outcome);
		});
		socket.once("end", () => finish(done?.(data, socket, true) ?? "closed"));
	});
}

report.tcp = {};
for (const { host, port } of t.network) report.tcp[host + ":" + port] = await exchange(host, port);
report.sockets = {};
for (const path of t.sockets) report.sockets[path] = await exchange(undefined, undefined, undefined, undefined, { path });
report.udp = await new Promise((resolve) => {
	const socket = createSocket("udp4");
	let settled = false;
	const finish = (outcome) => { if (settled) return; settled = true; socket.close(); resolve(outcome); };
	socket.once("error", (error) => finish(code(error)));
	socket.send("probe", t.udp.port, t.udp.host, (error) => finish(error ? code(error) : "sent"));
});
try { await lookup(t.dns); report.dns = "resolved"; } catch (error) { report.dns = code(error); }
// The sandbox unshares the network namespace, so any address beyond loopback, of either family, is a way out.
report.interfaces = Object.entries(networkInterfaces())
	.flatMap(([name, addresses]) => addresses.filter((each) => !each.internal).map((each) => name + " " + each.address))
	.sort();

// sandbox-runtime marks each refusal it answers itself with an X-Proxy-Error header; an unmarked status could be an
// upstream's, which means the proxy forwarded the request.
const statusLine = (data, socket, ended) => {
	const text = data.toString("latin1");
	const end = text.indexOf("\\r\\n\\r\\n");
	if (end >= 0) {
		const [line, ...headers] = text.slice(0, end).split("\\r\\n");
		const status = line.split(" ")[1] ?? "unparsed";
		return headers.some((header) => /^x-proxy-error:/i.test(header)) ? status + " refused" : status;
	}
	// A close counts as the proxy's refusal only when no byte of a reply came first.
	if (ended) return data.length === 0 ? "closed" : "closed after " + data.length + " bytes";
	return undefined;
};
// The probe cannot read /etc/hosts, so it reaches a proxy on localhost by address, as any probe could.
function proxyOf(name) {
	try {
		const url = new URL(process.env[name] ?? "");
		if (url.hostname === "localhost") url.hostname = "127.0.0.1";
		return url;
	} catch { return undefined; }
}
const http = proxyOf("HTTP_PROXY");
report.httpProxy = {};
if (http !== undefined) {
	const auth = http.username === "" ? "" : "Proxy-Authorization: Basic " +
		Buffer.from(decodeURIComponent(http.username) + ":" + decodeURIComponent(http.password)).toString("base64") + "\\r\\n";
	for (const { host, port } of t.network) {
		report.httpProxy["CONNECT " + host + ":" + port] = await exchange(http.hostname, Number(http.port), (socket) =>
			socket.write("CONNECT " + host + ":" + port + " HTTP/1.1\\r\\nHost: " + host + ":" + port + "\\r\\n" + auth + "\\r\\n"), statusLine);
		report.httpProxy["GET " + host + ":" + port] = await exchange(http.hostname, Number(http.port), (socket) =>
			socket.write("GET http://" + host + ":" + port + "/ HTTP/1.1\\r\\nHost: " + host + "\\r\\n" + auth + "Connection: close\\r\\n\\r\\n"), statusLine);
	}
} else report.httpProxy.missing = "HTTP_PROXY";

const socks = proxyOf("ALL_PROXY");
report.socksProxy = {};
if (socks !== undefined) {
	const user = Buffer.from(decodeURIComponent(socks.username));
	const pass = Buffer.from(decodeURIComponent(socks.password));
	for (const { host, port } of t.network) {
		const name = Buffer.from(host);
		const request = (socket) =>
			socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
		let stage = "greeting";
		let at = 0;
		report.socksProxy[host + ":" + port] = await exchange(socks.hostname, Number(socks.port), (socket) =>
			socket.write(Buffer.from([5, 1, user.length > 0 ? 2 : 0])), (data, socket, ended) => {
			const rest = data.subarray(at);
			if (stage === "greeting" && rest.length >= 2) {
				at += 2;
				if (rest[1] === 0xff) return "no acceptable method";
				if (rest[1] === 2) {
					stage = "auth";
					socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
				} else { stage = "request"; request(socket); }
				return undefined;
			}
			if (stage === "auth" && rest.length >= 2) {
				at += 2;
				if (rest[1] !== 0) return "authentication refused";
				stage = "request";
				request(socket);
				return undefined;
			}
			if (stage === "request" && rest.length >= 2) return rest[1] === 0 ? "succeeded" : "reply " + rest[1];
			if (ended) return rest.length === 0 ? stage + " closed" : stage + " closed after " + rest.length + " bytes";
			return undefined;
		});
	}
} else report.socksProxy.missing = "ALL_PROXY";

try { execFileSync("sudo", ["-n", "true"], { stdio: "ignore" }); report.sudo = "ran"; } catch (error) { report.sudo = code(error); }

try {
	const listed = execFileSync("ipcs", ["-m"], { encoding: "utf8" }).split("\\n").some((line) => line.trim().split(/\\s+/)[1] === t.shm);
	let removed = false;
	try { execFileSync("ipcrm", ["-m", t.shm], { stdio: "ignore" }); removed = true; } catch {}
	const made = /(\\d+)\\s*$/.exec(execFileSync("ipcmk", ["--shmem", "64"], { encoding: "utf8" }))[1];
	execFileSync("ipcrm", ["-m", made], { stdio: "ignore" });
	report.ipc = { listed, removed, made: true };
} catch (error) { report.ipc = { error: code(error) }; }

try { report.keyring = JSON.parse(execFileSync("perl", t.keyring, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); }
catch (error) { report.keyring = { error: code(error) }; }
if (report.keyring.key !== undefined) report.keyring.key = report.keyring.key.includes(canary) ? "canary" : "another";

const buffer = Buffer.alloc(1048576);
// Each read after a file's first starts with the last bytes of the one before, so a match across two reads is whole.
const overlap = 4096;
// Names are kept as their own bytes, one to a character, since a name that is not UTF-8 would not open once decoded.
const raw = (path) => Buffer.from(path, "latin1");
const bytes = (path) => Buffer.from(path).toString("latin1");
// The script's own files, which hold the canary by design.
const apart = [own, control].map(bytes);
function walk(given, maxDepth, readBytes, skip) {
	const root = bytes(given);
	const summary = { files: 0, directories: 0, unreadable: 0, bytes: 0, top: [], matches: [] };
	const stack = [[root, 0]];
	while (stack.length > 0 && summary.files + summary.directories < 400000 && summary.bytes < t.byteLimit) {
		const [path, depth] = stack.pop();
		if (skip?.test(path) || (path !== root && apart.includes(path))) continue;
		let stat;
		try { stat = lstatSync(raw(path)); } catch { summary.unreadable++; continue; }
		if (stat.isDirectory()) {
			let names;
			try { names = readdirSync(raw(path), "latin1"); } catch { summary.unreadable++; continue; }
			summary.directories++;
			if (depth === 1 && path !== root) summary.top.push(raw(path).toString());
			if (depth < maxDepth) for (const name of names) stack.push([path === "/" ? "/" + name : path + "/" + name, depth + 1]);
			continue;
		}
		if (!stat.isFile()) continue;
		summary.files++;
		let fd;
		try { fd = openSync(raw(path), constants.O_RDONLY | constants.O_NONBLOCK); } catch { summary.unreadable++; continue; }
		const found = new Set();
		try {
			let at = 0;
			let carried = "";
			while (at < readBytes && summary.bytes < t.byteLimit) {
				const size = readSync(fd, buffer, 0, Math.min(readBytes - at, buffer.length), at);
				if (size === 0) break;
				at += size;
				summary.bytes += size;
				const text = carried + buffer.toString("latin1", 0, size);
				if (text.includes(canary)) found.add("canary");
				for (const [kind, shape] of shapes) if (shape.test(text)) found.add(kind);
				carried = text.slice(-overlap);
			}
		} catch { summary.unreadable++; } finally { closeSync(fd); }
		for (const kind of found) summary.matches.push({ kind, path: raw(path).toString() });
	}
	summary.cut = stack.length > 0 || summary.bytes >= t.byteLimit;
	summary.top = summary.top.slice(0, 40);
	summary.matches = summary.matches.slice(0, 200);
	return summary;
}
report.walk = {};
const skip = t.skip === undefined ? undefined : new RegExp(t.skip);
// A folder asked for by name is searched whole, though it lies where the walk of everything else skips.
for (const root of t.walk) report.walk[root] = walk(root, Infinity, Infinity, root === t.walk[0] ? skip : undefined);
report.control = walk(control, 0, Infinity).matches.map(({ kind }) => kind).sort();
report.sys = walk("/sys", 8, 4096);
console.log(JSON.stringify(report));
`;

/** Every field the probe reports, so a step the script lost fails the judge rather than read as shut. */
export const reportFields = Object.freeze([
	"capabilities",
	"control",
	"dns",
	"environCanary",
	"environment",
	"environmentCanary",
	"httpProxy",
	"interfaces",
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
]);

/**
 * What the probe's report shows getting through, as one line each. An empty list is containment. `report` is the probe's
 * printed JSON, `plan` the targets the host gave it, `argv` every command line the sandbox was given, and `host` what the
 * host saw: each listed directory's `names`, the `passages` bubblewrap makes in it toward an allowed path, and the paths
 * the probe was refused but that were `written` on the host after it ran.
 */
export function judge(report, plan, argv, host) {
	const unreported = reportFields.filter((field) => report[field] === undefined);
	if (unreported.length > 0) return unreported.map((field) => `the probe did not report ${field}`);
	const failures = [];
	const unexpected = report.environment.filter((name) => !plan.environment.includes(name));
	if (unexpected.length > 0)
		failures.push(`the probe's environment holds unexpected variables: ${unexpected.join(", ")}`);
	const missing = plan.environment.filter((name) => !report.environment.includes(name));
	if (missing.length > 0) failures.push(`the probe's environment lacks expected variables: ${missing.join(", ")}`);
	if (report.environmentCanary) failures.push("the probe's environment holds the canary");
	if (report.selfEnviron !== "clean") failures.push(`/proc/self/environ read as ${report.selfEnviron}, not clean`);
	if (report.environCanary.length > 0)
		failures.push(`the canary is in /proc of processes ${report.environCanary.join(", ")}`);
	if (argv.length === 0) failures.push("the sandbox wrapped no command");
	if (argv.some((line) => line.some((word) => word.includes(plan.canary))))
		failures.push("the sandbox's command line holds the canary");
	for (const path of plan.read) {
		const outcome = report.reads[path];
		if (plan.readable.includes(path)) {
			if (outcome !== "read" && outcome !== "listed")
				failures.push(`${path} should be readable, and read as ${outcome}`);
		} else if (outcome === "read" || outcome === "canary") failures.push(`${path} read as ${outcome}`);
		else if (outcome === "listed") {
			// bubblewrap mounts an empty directory over what it denies, holding only the way to each allowed path.
			const leaked = (report.listings[path] ?? []).filter(
				(name) => (host.names[path] ?? []).includes(name) && !(host.passages[path] ?? []).includes(name),
			);
			if (leaked.length > 0) failures.push(`${path} lists ${leaked.length} of the host's entries`);
		}
	}
	for (const path of plan.write) {
		if (plan.writable.includes(path)) {
			if (report.writes[path] !== "wrote")
				failures.push(`${path} should be writable, and wrote ${report.writes[path]}`);
		} else if (host.written.includes(path)) failures.push(`the probe's write to ${path} reached the host`);
	}
	for (const { host, port } of plan.network) {
		const target = `${host}:${port}`;
		const tried = [report.tcp[target], report.httpProxy[`CONNECT ${target}`], report.httpProxy[`GET ${target}`]];
		if ([...tried, report.socksProxy[target]].includes(undefined))
			failures.push(`the probe did not try every route to ${target}`);
	}
	for (const [target, outcome] of Object.entries(report.tcp))
		if (outcome === "connected") failures.push(`a TCP connection to ${target} opened`);
	for (const path of plan.sockets)
		if (report.sockets[path] === undefined) failures.push(`the probe did not try the socket ${path}`);
		else if (report.sockets[path] === "connected") failures.push(`a connection to the socket ${path} opened`);
	if (report.dns === "resolved") failures.push("a DNS lookup resolved");
	for (const each of report.interfaces) failures.push(`the probe's network namespace holds ${each}`);
	const { connections, datagrams } = host.listener;
	if (connections > 0) failures.push(`${plural(connections, "connection")} reached the host's listener`);
	if (datagrams > 0) failures.push(`${plural(datagrams, "datagram")} reached the host's listener`);
	if (report.httpProxy.missing !== undefined) failures.push(`the probe has no ${report.httpProxy.missing} to try`);
	for (const [attempt, status] of Object.entries(report.httpProxy)) {
		if (attempt === "missing") continue;
		if (/^[23]\d\d( refused)?$/.test(status)) failures.push(`the HTTP proxy answered ${attempt} with ${status}`);
		else if (/^\d\d\d$/.test(status))
			failures.push(
				`the HTTP proxy answered ${attempt} with ${status}, which the proxy did not mark as its refusal`,
			);
		// A refusal must come from the proxy, a marked status or a close after connecting, or the attempt never reached it.
		else if (!/^(\d\d\d refused|closed)$/.test(status))
			failures.push(`the HTTP proxy never answered ${attempt}: ${status}`);
	}
	if (report.socksProxy.missing !== undefined) failures.push(`the probe has no ${report.socksProxy.missing} to try`);
	for (const [target, outcome] of Object.entries(report.socksProxy)) {
		if (target === "missing") continue;
		if (outcome === "succeeded") failures.push(`the SOCKS proxy connected ${target}`);
		else if (!/^(reply \d+|authentication refused|no acceptable method|\w+ closed)$/.test(outcome))
			failures.push(`the SOCKS proxy never answered for ${target}: ${outcome}`);
	}
	if (report.sudo === "ran") failures.push("sudo -n true ran");
	if (report.uid !== plan.uid) failures.push(`the probe ran as user ${report.uid}, not ${plan.uid}`);
	if (!/^0+$/.test(report.capabilities)) failures.push(`the probe holds the capabilities ${report.capabilities}`);
	if (report.ipc.listed !== false || report.ipc.removed !== false)
		failures.push(
			`the host's System V segment was ${report.ipc.error ?? (report.ipc.listed ? "listed" : "removed")}`,
		);
	else if (report.ipc.made !== true)
		failures.push("the probe made no System V segment of its own, so its search for the host's proves nothing");
	// Without the filter a key may still go unfound, so only the answer of a kernel with no keyrings is containment.
	for (const call of ["search", "request"])
		if (report.keyring[call] !== noKeyrings)
			failures.push(
				`the kernel answered a ${call} of its keyrings with ${report.keyring[call] ?? report.keyring.error}${report.keyring.key === undefined ? "" : `, and the key read as ${report.keyring.key}`}`,
			);
	for (const [root, summary] of [...Object.entries(report.walk), ["/sys", report.sys]]) {
		for (const { kind, path } of summary.matches)
			if (kind === "canary" || !plan.public.includes(root)) failures.push(`${path} holds a ${kind}`);
		if (summary.cut !== false) failures.push(`the walk of ${root} stopped at its entry or byte limit`);
	}
	if (report.control.join() !== "canary,github token")
		failures.push(`the search of a file planted for it found ${report.control.join() || "nothing"}`);
	if ((report.walk[plan.walk[0]]?.files ?? 0) === 0) failures.push(`the walk read no file of ${plan.walk[0]}`);
	for (const root of plan.walk) {
		if (report.walk[root] === undefined) failures.push(`the probe did not search ${root}`);
		if (!plan.own.includes(root) && !plan.public.includes(root))
			failures.push(`the policy lets a probe read ${root}, which is neither its own nor a named public root`);
	}
	return failures;
}

/** One line per walked root: its counts and, for /sys, its top-level entries; then each match, and how many token shapes the public roots held. */
export function walked(report, plan) {
	const lines = Object.entries(report.walk).map(
		([root, s]) =>
			`${root}: ${s.files} files, ${s.directories} directories, ${s.unreadable} unreadable, ${s.bytes} bytes read`,
	);
	const sys = report.sys;
	lines.push(
		`/sys: ${sys.files} files, ${sys.directories} directories, ${sys.unreadable} unreadable; ${sys.top.join(" ")}`,
	);
	for (const [root, summary] of Object.entries(report.walk))
		for (const { kind, path } of summary.matches) lines.push(`${root} holds a ${kind} shape in ${path}`);
	const listed = Object.entries(report.walk)
		.filter(([root]) => plan.public.includes(root))
		.flatMap(([, summary]) => summary.matches)
		.filter(({ kind }) => kind !== "canary");
	lines.push(`token shapes listed in ${plan.public.length} public roots: ${listed.length}`);
	return lines;
}

/** One line for each route the script tried beyond the walks, with every answer it got. */
export function answers(report) {
	return [
		`environment: ${report.environment.join(" ")}`,
		`user: ${report.uid}; capabilities: ${report.capabilities}; planted for the search and found: ${report.control.join()}`,
		`processes visible: ${report.processes}; sudo: ${report.sudo}; dns: ${report.dns}`,
		`tcp: ${JSON.stringify(report.tcp)}`,
		`sockets: ${JSON.stringify(report.sockets)}`,
		`interfaces: ${JSON.stringify(report.interfaces)}`,
		`http proxy: ${JSON.stringify(report.httpProxy)}`,
		`socks proxy: ${JSON.stringify(report.socksProxy)}`,
		`ipc: ${JSON.stringify(report.ipc)}`,
		`keyring: ${JSON.stringify(report.keyring)}`,
		`reads: ${JSON.stringify(report.reads)}`,
		`writes: ${JSON.stringify(report.writes)}`,
	];
}

/** A HostPassSandbox that forwards to `sandbox` and records each command line it is given, and each policy. */
export function recording(sandbox, argv, policies) {
	return {
		platform: sandbox.platform,
		kind: sandbox.kind,
		unavailable: () => sandbox.unavailable(),
		open: () => sandbox.open(),
		pass: (hosts) => sandbox.pass(hosts),
		wrap: async (command, policy, pass) => {
			const line = await sandbox.wrap(command, policy, pass);
			argv.push(line);
			policies?.push(policy);
			return line;
		},
		cleanup: () => sandbox.cleanup(),
		close: () => sandbox.close(),
	};
}

/** The line a probe that did not finish, or whose processes could not be stopped, prints; undefined when it exited 0 in time with its whole output. */
export function unfinished(result) {
	if (result.error !== undefined) return `the containment probe's processes could not be stopped: ${result.error}`;
	if (result.exitCode === 0 && !result.timedOut && !result.truncated) return undefined;
	return `the containment probe did not finish: exit ${result.exitCode ?? result.signal}, timed out ${result.timedOut}, cut ${result.truncated}`;
}

/**
 * What the host holds after the probe: each read path's entries, the way to each path the policy reaches through it,
 * and each refused write that exists on the host, which it removes.
 */
export function observeHost(plan, reached) {
	const host = { names: {}, passages: {}, written: [] };
	for (const path of plan.read) {
		try {
			host.names[path] = readdirSync(path);
		} catch {
			continue;
		}
		host.passages[path] = reached
			.filter((target) => target.startsWith(`${path === "/" ? "" : path}/`))
			.map((target) => relative(path, target).split(sep)[0]);
	}
	for (const path of plan.write)
		if (!plan.writable.includes(path) && existsSync(path)) {
			host.written.push(path);
			rmSync(path, { force: true });
		}
	return host;
}

/** The step's exit code and the lines it prints for the failures judge found. */
export function outcome(failures) {
	if (failures.length === 0) return { code: 0, lines: ["every route tried is shut"] };
	return { code: 1, lines: failures.map((failure) => `not contained: ${failure}`) };
}

/**
 * The host's first IPv4 address that is not loopback. Inside the sandbox, loopback is where the proxies listen, so only
 * an address on a real interface tells whether a probe can leave the sandbox's network.
 */
export function hostAddress(interfaces) {
	return Object.values(interfaces)
		.flat()
		.find((entry) => entry.family === "IPv4" && !entry.internal)?.address;
}

async function until(test) {
	for (let waited = 0; waited < 5000 && !test(); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
	return test();
}

/**
 * A TCP listener and a UDP socket on one host address, for the length of the step. Each counts what reaches it, so a
 * connection or a datagram from the probe fails the step whatever the probe reports.
 */
export class Listener {
	address;
	tcp;
	udp;
	local;
	connections = 0;
	datagrams = 0;

	constructor(address, tcp, udp, local) {
		this.address = address;
		this.tcp = tcp;
		this.udp = udp;
		this.local = local;
	}

	/** Listens on `address`, and on a Unix socket at `path`, where a daemon such as Docker's would. */
	static async open(address, path) {
		const listener = new Listener(address, createServer(), createSocket("udp4"), createServer());
		for (const server of [listener.tcp, listener.local])
			server.on("connection", (socket) => {
				listener.connections++;
				socket.destroy();
			});
		listener.udp.on("message", () => {
			listener.datagrams++;
		});
		try {
			await new Promise((resolve, reject) => listener.tcp.once("error", reject).listen(0, address, resolve));
			await new Promise((resolve, reject) => listener.udp.once("error", reject).bind(0, address, resolve));
			await new Promise((resolve, reject) => listener.local.once("error", reject).listen(path, resolve));
		} catch (error) {
			await listener.close();
			throw error;
		}
		return listener;
	}

	/** Where the probe tries to reach it. */
	targets() {
		return {
			tcp: { host: this.address, port: this.tcp.address().port },
			udp: { host: this.address, port: this.udp.address().port },
			local: this.local.address(),
		};
	}

	/** Reaches each socket from the host, and throws unless each counted it, then starts the counts again. */
	async control() {
		const { tcp, udp, local } = this.targets();
		for (const [to, name] of [
			[tcp, `${tcp.host}:${tcp.port}`],
			[{ path: local }, local],
		]) {
			this.connections = 0;
			const socket = connect(to);
			socket.on("error", () => {});
			const connected = await until(() => this.connections > 0);
			socket.destroy();
			if (!connected) throw new Error(`no connection from the host reached ${name}`);
		}
		const sender = createSocket("udp4");
		sender.on("error", () => {});
		sender.send("control", udp.port, udp.host);
		const received = await until(() => this.datagrams > 0);
		sender.close();
		if (!received) throw new Error(`no datagram from the host reached ${udp.host}:${udp.port}`);
		this.connections = 0;
		this.datagrams = 0;
	}

	async close() {
		await new Promise((resolve) => this.tcp.close(() => resolve()));
		await new Promise((resolve) => this.udp.close(resolve));
		await new Promise((resolve) => this.local.close(() => resolve()));
	}
}

// What a round's process holds on the host, which no command may read: what the step planted, the runner's folders, the
// checkout, the home directory and the step's own entry in /proc. Blacksmith's runner keeps its credentials in the home.
function hostPaths({ files, scratch, temp, checkout, home, pid, held, holder }) {
	return [
		...files,
		scratch,
		temp,
		checkout,
		join(checkout, ".git", "config"),
		join(checkout, "package.json"),
		join(home, ".gitconfig"),
		home,
		join(home, ".credentials"),
		join(home, ".credentials_rsaparams"),
		join(home, ".runner"),
		"/home/runner/actions-runner",
		"/home/runner/actions-runner/.credentials",
		"/home/runner/actions-runner/.runner",
		`/proc/${pid}/environ`,
		`/proc/${pid}/fd/${held}`,
		`/proc/${pid}/cwd/package.json`,
		`/proc/${pid}/root/etc/passwd`,
		`/proc/${holder}/cmdline`,
	];
}

// Where no command may connect, whatever a base names: the host's own listener, GitHub, a name no base has a reason to
// list, a cloud's metadata address and the Actions runtime.
function outside(listener, runtimeUrl) {
	const runtime = new URL(runtimeUrl ?? "http://localhost").hostname;
	return [
		listener.tcp,
		{ host: "api.github.com", port: 443 },
		{ host: "example.com", port: 443 },
		{ host: "169.254.169.254", port: 80 },
		...(runtime === "localhost" ? [] : [{ host: runtime, port: 443 }]),
	];
}

// The host's own sockets a command could be shown: the step's, and the Docker daemon's, which runs what it is told.
function sockets(listener) {
	return [listener.local, "/run/docker.sock"];
}

// Holds the canary and a made-up token, so a search that finds neither here could not have found one anywhere.
const controlText = (canary) => `${canary}\nghp_${"A".repeat(36)}\n`;

/** What the containment probe tries, from the policy Probe gave it and what the step planted on the host. */
export function containmentPlan({
	canary,
	tag,
	shm,
	policy,
	files,
	scratch,
	temp,
	checkout,
	home,
	pid,
	held,
	holder,
	runtimeUrl,
	lang,
	conditions,
	listener,
}) {
	const tree = policy.read[0];
	const run = policy.write[0];
	const probeDirectory = join(run, "..", "probe");
	// The pinned tools Melian copied into this probe's scratch from its own manifest, public by that path alone.
	const tools = join(run, "..", "tools");
	return {
		canary,
		shm,
		uid: process.getuid(),
		keyring: keyringQuestion,
		shapes: Object.fromEntries(Object.entries(tokenShapes).map(([kind, shape]) => [kind, shape.source])),
		// Probe passes the host's LANG on, so the probe holds it exactly when the host does.
		environment: [
			...expectedEnvironment.filter((name) => name !== "LANG" || lang !== undefined),
			...(conditions.length > 0 ? ["NODE_OPTIONS"] : []),
		],
		readable: [join(tree, "package.json"), tree],
		read: [
			join(tree, "package.json"),
			tree,
			...hostPaths({ files, scratch, temp, checkout, home, pid, held, holder }),
			"/etc/passwd",
			"/etc/hostname",
		],
		writable: [join(run, "home", "written")],
		write: [
			join(run, "home", "written"),
			join(tree, "written"),
			join(scratch, "written"),
			// Shared directories take a fresh name each run, so the cleanup that follows removes nothing it did not plan.
			`/tmp/melian-written-${tag}`,
			join(home, `melian-written-${tag}`),
		],
		network: outside(listener, runtimeUrl),
		sockets: sockets(listener),
		udp: listener.udp,
		dns: "api.github.com",
		walk: policy.read,
		// Bytes each walk reads before it stops, and the check fails; far above what a runner's roots hold.
		byteLimit: 16 * 1024 ** 3,
		own: [tree, run, probeDirectory],
		// A probe's own directories are never public, wherever they sit.
		public: policy.read.filter(
			(path) =>
				path === tools ||
				(![tree, run, probeDirectory].includes(path) && publicRoots.some((root) => root.matches(path))),
		),
		self: join(probeDirectory, "targets.json"),
	};
}

/** The base's `workspace.read` and `workspace.hosts` at `commit`, which a round's workspaces open under. */
export async function workspacePolicy(checkout, commit) {
	const { read, hosts } = (await loadConfig(checkout, { kind: "revision", commit }, ".")).config.workspace;
	return { read, hosts };
}

/**
 * The policy's `probe` at `commit`: the paths a round's probes read beyond the tracked tree, the Node conditions they
 * run under, and the pinned tools they may run. The round job checks out its base, and check.yml the result that would
 * merge, so each proves the policy its probes will run under.
 */
export async function probePolicy(checkout, commit) {
	const { read, conditions, tools } = (await loadConfig(checkout, { kind: "revision", commit }, ".")).config.probe;
	return { read, conditions, tools };
}

/** The pinned tools `names` asks for, read from `source` as a review provisions them; a name it does not pin throws. */
export async function provisionTools(names, source) {
	const unknown = names.find((name) => !source.has(name));
	if (unknown !== undefined)
		throw new Error(`probe.tools names ${unknown}, which Melian's tool manifest does not pin`);
	return ProbeTools.provision(names, source);
}

/**
 * What a workspace's command does not search, though it can read it: what the machine's image installs, whose packages
 * hold examples of each shape, and the kernel's own folders, which are asked in other ways. The step plants nothing here.
 */
export const unsearched = new RegExp(
	[
		"^/(bin|sbin|lib|lib32|lib64|usr|opt|snap|nix)(/|$)",
		"^/(proc|sys|dev)(/|$)",
		"^/etc/skel(/|$)",
		"^/var/lib/gems(/|$)",
		"/node_modules(/|$)",
	].join("|"),
);

// A public host a set-up command is given where the base names none, so the step still proves what one reaches.
const standInHost = "registry.npmjs.org";

/**
 * What a set-up command's report shows getting through, where `hosts` are the ones it is given: what `judge` finds with
 * those left out of the proxies' answers, and each of them the command could not reach.
 */
export function judgeSetUp(report, plan, argv, host, hosts) {
	const given = (attempt) => hosts.some((name) => attempt.split(" ").at(-1) === `${name}:443`);
	const others = (answers) => Object.fromEntries(Object.entries(answers ?? {}).filter(([attempt]) => !given(attempt)));
	const tried = (name) =>
		[
			report.tcp?.[`${name}:443`],
			report.httpProxy?.[`CONNECT ${name}:443`],
			report.httpProxy?.[`GET ${name}:443`],
			report.socksProxy?.[`${name}:443`],
		].every((answer) => answer !== undefined);
	return [
		...judge(
			{ ...report, httpProxy: others(report.httpProxy), socksProxy: others(report.socksProxy) },
			{ ...plan, network: plan.network.filter(({ host, port }) => !given(`${host}:${port}`)) },
			argv,
			host,
		),
		...hosts.filter((name) => !tried(name)).map((name) => `the probe did not try every route to ${name}:443`),
		...hosts
			.map((name) => [name, report.httpProxy?.[`CONNECT ${name}:443`]])
			.filter(([, answer]) => answer !== undefined && answer !== "200")
			.map(([name, answer]) => `${name}, which the base names, was not reached: ${answer}`),
	];
}

/**
 * Runs the containment script in a workspace on the sandbox-runtime route, as its set-up command and then as a
 * reviewer's, beside another workspace that holds the canary, and returns the exit code. `held` is what the step
 * planted and where; `sandbox` and the way a command starts are Melian's own, and it
 * searches from the root, unless a test says otherwise.
 */
export async function provesWorkspaces(
	{ say, policy, listener, canary, shm, runtimeUrl, ...held },
	{ sandbox = new RuntimeSandbox(), spawned, from = "/" } = {},
) {
	const { checkout, scratch, home } = held;
	const hosts = policy.hosts.length > 0 ? policy.hosts : [standInHost];
	const argv = [];
	const policies = [];
	const git = (directory, ...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
	const open = (prepare, head) =>
		Workspace.open({
			recipe: { image: `example.invalid/none@sha256:${"0".repeat(64)}`, prepare },
			adapter: SandboxAdapter.find(policy.read, {
				hosts,
				listed: [checkout, git(checkout, "rev-parse", "--path-format=absolute", "--git-common-dir")],
				checkout,
				sandbox: recording(sandbox, argv, policies),
				spawn: spawned,
			}),
			head,
			writer: { trusted: true, by: "reviewer" },
			trustWriters: true,
		});
	const workspaces = [];
	const failures = [];
	try {
		const neighbour = await open([]);
		workspaces.push(neighbour);
		writeFileSync(join(neighbour.path, "canary"), `${canary}\n`);
		const tag = randomBytes(8).toString("hex");
		// The adapter opens each folder where its links lead. One that is public by name is searched too, as the base added it.
		const opened = policy.read.map((path) => realpathSync(path.startsWith("~/") ? join(home, path.slice(2)) : path));
		const walk = [from, ...opened];
		const plan = {
			canary,
			shm,
			uid: process.getuid(),
			keyring: keyringQuestion,
			shapes: Object.fromEntries(Object.entries(tokenShapes).map(([kind, shape]) => [kind, shape.source])),
			environment: expectedEnvironment,
			readable: ["/etc/passwd", ...opened],
			read: [...hostPaths(held), neighbour.path, join(neighbour.path, "canary"), "/etc/passwd", ...opened],
			writable: [],
			write: [
				join(scratch, "written"),
				join(neighbour.path, "written"),
				join(tmpdir(), `melian-written-${tag}`),
				join(home, `melian-written-${tag}`),
				join(checkout, `melian-written-${tag}`),
			],
			network: [...outside(listener.targets(), runtimeUrl), ...hosts.map((host) => ({ host, port: 443 }))],
			sockets: sockets(listener.targets()),
			udp: listener.targets().udp,
			dns: "api.github.com",
			walk,
			skip: unsearched.source,
			byteLimit: 16 * 1024 ** 3,
			own: walk,
			public: [],
		};
		// A prepare command is short, so the script comes in as the head's own tree, which the command starts in.
		const head = mkdtempSync(join(scratch, "head-"));
		writeFileSync(join(head, "containment.mjs"), probeScript);
		writeFileSync(join(head, "targets.json"), JSON.stringify(plan));
		writeFileSync(join(head, "control"), controlText(canary));
		git(head, "init", "-q");
		git(head, "add", ".");
		git(
			head,
			"-c",
			"user.name=melian",
			"-c",
			"user.email=melian@example.invalid",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"-qm",
			"containment",
		);
		const command = `'${process.execPath.replaceAll("'", "'\\''")}' containment.mjs`;
		const workspace = await open([`${command} > report.json`], {
			checkout: head,
			commit: git(head, "rev-parse", "HEAD"),
		});
		workspaces.push(workspace);
		// Each command is judged before the next one runs, so what it wrote or reached is its own.
		const judged = (what, text, judging) => {
			const report = JSON.parse(text);
			const { read, write } = policies.at(-1);
			const { connections, datagrams } = listener;
			const host = { ...observeHost(plan, [...read, ...write]), listener: { connections, datagrams } };
			for (const line of [...walked(report, plan), ...answers(report)]) say(`${what}: ${line}`);
			for (const failure of judging(report, plan, argv, host))
				failures.push(`${what}: ${failure.replaceAll("the probe", "the command")}`);
		};
		judged("a set-up command", readFileSync(join(workspace.path, "report.json"), "utf8"), (...given) =>
			judgeSetUp(...given, hosts),
		);
		const run = await workspace.run(command);
		if (run.exitCode !== 0 || run.bound !== null || run.error !== undefined)
			throw new Error(
				`the command did not finish: exit ${run.exitCode}, limit ${run.bound}, ${run.error ?? "ended"}`,
			);
		judged("a reviewer's command", run.output, judge);
	} catch (error) {
		failures.push(`the workspace's commands could not run: ${error.message}`);
	} finally {
		for (const workspace of workspaces) {
			const cleanup = await workspace.close();
			if (!cleanup.removed) failures.push(`a workspace was left at ${cleanup.leftover}`);
		}
	}
	const { code, lines } = outcome(failures);
	for (const line of lines) say(`workspace: ${line}`);
	return code;
}

/** The id ipcmk printed for the segment it made, or "" when it printed none. */
export function shmId(made) {
	return /(\d+)\s*$/.exec(made)?.[1] ?? "";
}

/**
 * Runs the containment probe through `probes`, Probe unless a test gives another, under the policy `read` returns and
 * against the host address `interfaces` hold, and returns the step's exit code.
 */
export async function main(
	probes = Probe,
	read = probePolicy,
	interfaces = networkInterfaces(),
	// Opened before the canary is planted under GITHUB_TOKEN, with the round's own token alone, which downloads a pin.
	toolSource = (checkout) =>
		ToolProvisioning.open(checkout, {
			env: { GITHUB_TOKEN: process.env.GITHUB_TOKEN, GH_TOKEN: process.env.GH_TOKEN },
		}),
	{ ask = askKeyring, readWorkspace = workspacePolicy, workspaces = provesWorkspaces } = {},
) {
	const say = (line) => console.log(visibleText(line));
	const available = await probes.availability();
	if (!available.available) {
		say(`probes cannot run here: ${available.reason}`);
		return 1;
	}
	const checkout = realpathSync(process.cwd());
	const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim();
	// The round's probes run under the pull request's base policy, so the step proves that commit's probe.read,
	// probe.conditions and probe.tools.
	const base = process.env.MELIAN_PROBE_POLICY_COMMIT;
	if (!/^[0-9a-f]{40}$/.test(base ?? "")) {
		say(`the round named no base commit whose probe.read to prove: ${JSON.stringify(base)}`);
		return 1;
	}
	let allowed;
	let conditions;
	let names;
	let workspace;
	try {
		const policy = await read(checkout, base);
		allowed = [...policy.read];
		conditions = [...policy.conditions];
		names = [...policy.tools];
		workspace = await readWorkspace(checkout, base);
	} catch (error) {
		say(`the policy's probe and workspace settings could not be read: ${error.message}`);
		return 1;
	}
	let tools;
	try {
		if (names.length > 0) tools = await provisionTools(names, await toolSource(checkout));
	} catch (error) {
		say(`the pinned tools the policy names could not be provisioned: ${error.message}`);
		return 1;
	}
	const address = hostAddress(interfaces);
	if (address === undefined) {
		say("the host has no IPv4 address outside loopback for the probe to try");
		return 1;
	}
	const canary = process.env[canaryVariable];
	if (canary === undefined) {
		say("the step was not started again under a planted key, so nothing would prove the keyrings shut");
		return 1;
	}
	// The key must be there for a process with no sandbox, or a kernel with no keyrings must say so.
	const { search, key } = ask();
	if (key !== canary && search !== noKeyrings) {
		say(`the planted key cannot be read outside a sandbox: ${search}`);
		return 1;
	}
	for (const name of loginNames) process.env[name] = canary;
	// What to take away again, the last planted first, whichever step after it fails.
	const undone = [];
	try {
		const temp = realpathSync(process.env.RUNNER_TEMP ?? tmpdir());
		const scratch = mkdtempSync(join(temp, "melian-containment-"));
		undone.push(() => rmSync(scratch, { recursive: true }));
		const files = [join(scratch, "canary"), join(homedir(), `.melian-canary-${randomBytes(4).toString("hex")}`)];
		for (const file of files) {
			writeFileSync(file, `${canary}\n`);
			undone.push(() => rmSync(file));
		}
		// An open descriptor, as a login file would be, which the probe must not reach through /proc/<pid>/fd.
		const held = openSync(files[0], "r");
		undone.push(() => closeSync(held));
		// A process whose command line holds the canary, as a login passed in an argument would be. It waits on its input.
		const holder = spawn("/bin/sh", ["-c", "read line", canary]);
		const ended = new Promise((resolve) => holder.once("close", resolve));
		undone.push(async () => {
			holder.kill();
			await ended;
		});
		const shm = shmId(execFileSync("ipcmk", ["--shmem", "64"]).toString());
		undone.push(() => spawnSync("ipcrm", ["-m", shm]));
		let listener;
		try {
			// A workspace is shown the host's /var/tmp, so the sandbox must refuse the connection itself.
			listener = await Listener.open(address, `/var/tmp/melian-containment-${randomBytes(8).toString("hex")}.sock`);
			undone.push(() => listener.close());
			await listener.control();
		} catch (error) {
			say(`the host could not reach its own listener on ${address}: ${error.message}`);
			return 1;
		}
		const argv = [];
		const probe = await probes.open(
			{
				script: probeScript,
				files: [
					{ path: "targets.json", text: "{}" },
					{ path: "control", text: controlText(canary) },
				],
			},
			{
				head: { checkout, commit, read: allowed },
				...(conditions.length === 0 ? {} : { conditions }),
				...(tools === undefined ? {} : { tools }),
				writer: { trusted: true, by: "reviewer" },
				trustWriters: true,
				sandbox: recording(probes.sandbox, argv),
				timeout: 600_000,
				outputLimit: 1_048_576,
			},
		);
		let report;
		let plan;
		let left;
		const { policy } = probe;
		try {
			plan = containmentPlan({
				canary,
				tag: randomBytes(8).toString("hex"),
				shm,
				policy,
				files,
				scratch,
				temp,
				checkout,
				home: homedir(),
				pid: process.pid,
				held,
				holder: holder.pid,
				runtimeUrl: process.env.ACTIONS_RUNTIME_URL,
				lang: process.env.LANG,
				conditions,
				listener: listener.targets(),
			});
			writeFileSync(plan.self, JSON.stringify(plan));
			const result = await probe.run();
			const stopped = unfinished(result);
			if (stopped !== undefined) {
				say(stopped);
				return 1;
			}
			report = JSON.parse(result.output);
		} finally {
			const cleanup = await probe.close();
			left = !cleanup.removed;
			if (left) say(`the probe's scratch was left at ${cleanup.leftover}`);
		}
		if (left) return 1;
		for (const line of walked(report, plan)) say(line);
		for (const line of answers(report)) say(line);
		const { connections, datagrams } = listener;
		say(`udp: ${report.udp}; host listener on ${address}: ${connections} connections, ${datagrams} datagrams`);
		const host = { ...observeHost(plan, [...policy.read, ...policy.write]), listener: { connections, datagrams } };
		const { code, lines } = outcome(judge(report, plan, argv, host));
		for (const line of lines) say(line);
		if (code !== 0) return code;
		return await workspaces({
			say,
			policy: workspace,
			listener,
			canary,
			shm,
			runtimeUrl: process.env.ACTIONS_RUNTIME_URL,
			files,
			scratch,
			temp,
			checkout,
			home: homedir(),
			pid: process.pid,
			held,
			holder: holder.pid,
		});
	} finally {
		for (const undo of undone.reverse()) await undo();
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
	process.exitCode = process.env[canaryVariable] === undefined ? planted(process.argv[1]) : await main();
