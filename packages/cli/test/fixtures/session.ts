import { registerSessionResourceCleanup } from "@melian-agent/pipeline/testing";

const timer = setTimeout(() => process.stderr.write("session expired\n"), 300_000);
registerSessionResourceCleanup(() => {
	clearTimeout(timer);
	process.stderr.write("session closed\n");
	throw new Error("provider cleanup failed");
});
