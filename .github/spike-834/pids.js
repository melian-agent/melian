// Asks for argv[2] sleeping children under a pids limit, then reports how many started, how many were refused, and how
// many tasks the container holds, so a limit is shown both at its bound and past it.
const { spawn } = require("node:child_process");
const { readdirSync, readFileSync } = require("node:fs");

const want = Number(process.argv[2]);
const children = [];
let refused = 0;
for (let i = 0; i < want; i++) {
	try {
		const child = spawn("sleep", ["30"], { stdio: "ignore" });
		child.on("error", () => {});
		if (child.pid) children.push(child);
		else refused++;
	} catch {
		refused++;
	}
}
const read = (file) => {
	try {
		return readFileSync(file, "utf8").trim();
	} catch {
		return "absent";
	}
};
setTimeout(() => {
	let tasks = 0;
	for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
		try {
			tasks += readdirSync(`/proc/${pid}/task`).length;
		} catch {}
	}
	console.log(
		`started=${children.length} refused=${refused} tasks=${tasks} pids.current=${read("/sys/fs/cgroup/pids.current")} pids.max=${read("/sys/fs/cgroup/pids.max")}`,
	);
	for (const child of children) child.kill();
	process.exit(0);
}, 500);
