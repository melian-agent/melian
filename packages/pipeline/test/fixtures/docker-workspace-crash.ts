// Opens a workspace under Docker on gVisor and runs a command that never ends, for a test that kills this process.
// Prints the workspace's path once the command writes to it. Exits by itself after two minutes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DockerAdapter, dockerSettings } from "../../src/docker-workspace.ts";
import { Workspace } from "../../src/workspace.ts";

setTimeout(() => process.exit(3), 120_000);
const workspace = await Workspace.open({
	recipe: { image: dockerSettings.checkImage, prepare: [] },
	adapter: await DockerAdapter.find({ name: () => process.argv[2]! + Math.random().toString(16).slice(2) }),
	writer: { trusted: true, by: "reviewer" },
	trustWriters: true,
});
void workspace.run("while :; do echo x >> started; sleep 1; done", { timeout: 600_000 });
while (!existsSync(join(workspace.path, "started"))) await new Promise((resolve) => setTimeout(resolve, 50));
console.log(workspace.path);
