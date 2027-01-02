import type * as nodeFs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rejection } from "../../core/test/fixtures/repo.ts";
import { Probe, ProbeError, type ProbeSandbox } from "../src/probe.ts";
import { neverStarted } from "../src/sandbox-refusal.ts";

const profile = "/etc/apparmor.d/bwrap-userns-restrict";
// What each Ubuntu machine holds at the two paths, never what the host running this test does.
const machine = vi.hoisted(() => ({ setting: undefined as string | undefined, profile: false, reads: [] as string[] }));

vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof nodeFs>();
	return {
		...fs,
		readFileSync: ((path: string, ...rest: [never]) => {
			if (path !== "/proc/sys/kernel/apparmor_restrict_unprivileged_userns") return fs.readFileSync(path, ...rest);
			machine.reads.push(path);
			if (machine.setting === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return machine.setting;
		}) as typeof fs.readFileSync,
		existsSync: (path: string) => {
			if (path !== "/etc/apparmor.d/bwrap-userns-restrict") return fs.existsSync(path);
			machine.reads.push(path);
			return machine.profile;
		},
	};
});

// The sandbox's own words, as GitHub's two Ubuntu machines printed them in run 53211050412.
const uidMap = "unshare: write failed /proc/self/uid_map: Operation not permitted";
// util-linux translates its own words and the system's, and never the program's name or the path.
const uidMapInGerman = "unshare: Schreiben fehlgeschlagen /proc/self/uid_map: Vorgang nicht zulässig";
const setgroups =
	"apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted; caller must provide CAP_SYS_ADMIN): Permission denied";

const settingOff = "`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`";
const profileOff = "`sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict`";
const settingNote = `Ubuntu's kernel setting kernel.apparmor_restrict_unprivileged_userns is on, which stops the sandbox; ${settingOff} turns it off`;
const profileNote = `Ubuntu's security profile for bubblewrap, ${profile}, is on this machine, which stops the sandbox while it is loaded; ${profileOff} unloads it`;
const weakens =
	"weakens a defence for every program on this machine until it restarts, which is fine on a machine made for one job and a person's choice on any other";
const choice = `Melian does not run it. It ${weakens}`;
const both = `${settingNote}. ${profileNote}. Melian runs neither. Each ${weakens}`;

beforeEach(() => {
	machine.setting = undefined;
	machine.profile = false;
	machine.reads = [];
});

describe("neverStarted", () => {
	it.each([
		["24.04 as it comes", "1\n", false, uidMap, `${settingNote}. ${choice}`],
		["26.04 as it comes", "1\n", true, uidMap, both],
		["a machine that runs in German", "1\n", true, uidMapInGerman, both],
		["26.04 with the kernel setting off", "0\n", true, setgroups, `${profileNote}. ${choice}`],
		["the profile's words while the setting is on too", "1\n", true, setgroups, both],
	])("names each defence in place, with its command, on %s", (_, value, present, text, note) => {
		machine.setting = value;
		machine.profile = present;
		expect(neverStarted("the command never started", `first\n${text}\nlast`)).toBe(
			`the command never started: first\n${text}\nlast. ${note}`,
		);
	});

	it.each([
		["the setting's words where it is off, whatever profile is there", "0\n", true, uidMap],
		["the setting's words where no such setting exists", undefined, true, uidMap],
		["the profile's words where no profile is there, whatever the setting", "1\n", false, setgroups],
	])("names none for %s", (_, value, present, text) => {
		machine.setting = value;
		machine.profile = present;
		expect(neverStarted("the command never started", text)).toBe(`the command never started: ${text}`);
	});

	it.each([
		"bwrap: No such file",
		"unshare: unshare failed: Operation not permitted",
		"cat: /proc/self/uid_map: No such file or directory",
		"apply-seccomp: write /proc/self/setgroups: Permission denied",
		"sh: unshare: write failed /proc/self/uid_map",
		"",
	])("reads nothing of the machine, and adds nothing, for another refusal: %j", (text) => {
		machine.setting = "1\n";
		machine.profile = true;
		expect(neverStarted("the command never started", text)).toBe(
			`the command never started${text === "" ? "" : `: ${text}`}`,
		);
		expect(machine.reads).toEqual([]);
	});
});

describe("a probe's refusal", () => {
	const sandboxThat = (script: (run: string) => string): ProbeSandbox => ({
		platform: "linux",
		kind: "fake",
		unavailable: () => undefined,
		open: async () => {},
		wrap: async (_command, policy) => ["/bin/sh", "-c", script(policy.write[0]!)],
		cleanup: () => {},
		close: async () => {},
	});

	it("names both defences through Probe.availability, which doctor prints and a review stores", async () => {
		machine.setting = "1\n";
		machine.profile = true;
		const refused = sandboxThat(() => `echo '${uidMap}' >&2; exit 1`);
		expect(await Probe.availability(refused)).toEqual({
			available: false,
			reason: `the probe never started: its sandbox exited 1: ${uidMap}. ${both}`,
		});
	});

	// A probe can delete the file that says it started, and print what it likes. Its runner still records how it ended, and a
	// probe that ends its runner first ends the sandbox by that signal.
	it.each([
		["leaves its runner's record", "", "exited 1"],
		["kills its runner", 'process.kill(process.ppid, "SIGKILL");', "exited 137"],
	])("names none when a probe that ran forges the refusal and %s", async (_, last, ended) => {
		machine.setting = "1\n";
		machine.profile = true;
		const open: ProbeSandbox = {
			...sandboxThat(() => ""),
			wrap: async (command) => ["/bin/bash", "-c", `( ${command} ); exit $?`],
		};
		const script = [
			'import { rmSync } from "node:fs";',
			'import { tmpdir } from "node:os";',
			'rmSync(tmpdir() + "/../started");',
			`console.error(${JSON.stringify(uidMap)});`,
			last,
			"process.exitCode = 1;",
		].join("\n");
		const probe = await Probe.open(
			{ script },
			{ writer: { trusted: true, by: "reviewer" }, trustWriters: true, sandbox: open },
		);
		try {
			const { message } = await rejection(probe.run(), ProbeError);
			expect(message).toContain(`the probe never started: its sandbox ${ended}: ${uidMap}`);
			expect(message).not.toContain("sudo");
			expect(machine.reads).toEqual([]);
		} finally {
			await probe.close();
		}
	});

	it("names none where the sandbox works, whatever files the machine holds", async () => {
		machine.setting = "1\n";
		machine.profile = true;
		const works = sandboxThat(
			(run) => `: > '${run}/started'; echo '${uidMap}'; printf '\\n{"code":0,"signal":null}\\n' >&3`,
		);
		expect(await Probe.availability(works)).toEqual({ available: true });
		expect(machine.reads).toEqual([]);
	});
});
