// Opens a workspace in Apple's container tool and runs a command that never ends, during prepare or after it, for a test
// that kills this process. The command says it runs by making the file `started`. Exits by itself after two minutes.
import { ContainerAdapter } from "../../src/container-workspace.ts";
import { Workspace } from "../../src/workspace.ts";

setTimeout(() => process.exit(3), 120_000);
const [tool, image, machine, network, during] = process.argv.slice(2) as [string, string, string, string, string];
const command = "while :; do echo x >> started; sleep 1; done";
const workspace = await Workspace.open({
	recipe: { image, prepare: during === "prepare" ? [command] : [] },
	adapter: await ContainerAdapter.find({ paths: [tool], name: () => machine, network: () => network }),
	writer: { trusted: true, by: "reviewer" },
	trustWriters: true,
});
await workspace.run(command, { timeout: 600_000 });
