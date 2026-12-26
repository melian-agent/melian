// Opens a workspace under sandbox-runtime and runs a command that never ends, for a test that kills this process. Prints
// the workspace's path once the command writes to it. Exits by itself after two minutes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SandboxAdapter } from "../../src/sandbox-workspace.ts";
import { Workspace } from "../../src/workspace.ts";

setTimeout(() => process.exit(3), 120_000);
const workspace = await Workspace.open({
	recipe: { image: `example.invalid/none@sha256:${"0".repeat(64)}`, prepare: [] },
	adapter: SandboxAdapter.find([], { listed: [] }),
	writer: { trusted: true, by: "reviewer" },
	trustWriters: true,
});
void workspace.run("while :; do echo x >> started; sleep 0.1; done", { timeout: 600_000 });
while (!existsSync(join(workspace.path, "started"))) await new Promise((resolve) => setTimeout(resolve, 50));
console.log(workspace.path);
