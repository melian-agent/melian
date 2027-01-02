import { existsSync, readFileSync } from "node:fs";

const setting = "kernel.apparmor_restrict_unprivileged_userns";
const profile = "/etc/apparmor.d/bwrap-userns-restrict";

// What the sandbox prints when each of Ubuntu's defences stops it. util-linux translates all but the name and the path.
const stoppedBySetting = /^unshare: .*\/proc\/self\/uid_map\b/m;
const stoppedByProfile = "apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted;";

function settingOn(): boolean {
	try {
		return readFileSync(`/proc/sys/${setting.replaceAll(".", "/")}`, "utf8").trim() === "1";
	} catch {
		return false;
	}
}

// The setting stops a sandbox before the profile can, so a refusal by one names the other too where it is in place. An
// ordinary user cannot list the loaded profiles, so the note claims only that the profile's file is there.
function ubuntuDefenses(text: string): string {
	const bySetting = stoppedBySetting.test(text);
	if (!bySetting && !text.includes(stoppedByProfile)) return "";
	const on = settingOn();
	const present = existsSync(profile);
	if (!(bySetting ? on : present)) return "";
	const notes = [
		...(on
			? [
					`Ubuntu's kernel setting ${setting} is on, which stops the sandbox; \`sudo sysctl -w ${setting}=0\` turns it off`,
				]
			: []),
		...(present
			? [
					`Ubuntu's security profile for bubblewrap, ${profile}, is on this machine, which stops the sandbox while it is loaded; \`sudo apparmor_parser -R ${profile}\` unloads it`,
				]
			: []),
	];
	const [run, each] = notes.length === 1 ? ["does not run it", "It"] : ["runs neither", "Each"];
	return `. ${notes.join(". ")}. Melian ${run}. ${each} weakens a defence for every program on this machine until it restarts, which is fine on a machine made for one job and a person's choice on any other`;
}

// Why a probe or command never started, from what was printed, which explains itself only where the sandbox wrote it.
export function neverStarted(what: string, text: string, { sandboxWrote } = { sandboxWrote: true }): string {
	return text === "" ? what : `${what}: ${text}${sandboxWrote ? ubuntuDefenses(text) : ""}`;
}
