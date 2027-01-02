import { type RunnerTask, type RunnerTestCase, TestRunner, type VitestTestRunner } from "vitest";

// Skips each test whose need is unmet once Vitest has applied every filter, so what it marks was asked for. A tag's own
// `skip` runs before the filters, and leaves no way to tell a test that was asked for from one that was left out.
function skipUnmet(task: RunnerTask): RunnerTestCase[] {
	if (task.mode !== "run") return [];
	if (task.type === "test") {
		if (task.meta.unmetNeed === undefined) return [];
		task.mode = "skip";
		task.result = { state: "skip" };
		task.meta.skippedFor = task.meta.unmetNeed;
		return [task];
	}
	const skipped = task.tasks.flatMap(skipUnmet);
	// As Vitest does for a suite its filters emptied, so that no hook of it runs.
	if (!task.tasks.some(({ mode }) => mode === "run")) task.mode = "skip";
	return skipped;
}

export default class extends TestRunner {
	// Declared for the type alone: Vitest adds the method that reports to the main process.
	declare onTaskUpdate: NonNullable<VitestTestRunner["onTaskUpdate"]>;

	async onCollected(files: RunnerTask[]): Promise<void> {
		// Vitest has sent its list already, and says nothing more of a test whose whole suite is skipped.
		const unsaid = files.flatMap(skipUnmet).filter((test) => (test.suite ?? test.file).mode === "skip");
		await this.onTaskUpdate(
			unsaid.map(({ id, result, meta }) => [id, result, meta]),
			unsaid.flatMap(({ id }) => [
				[id, "test-prepare", undefined],
				[id, "test-finished", undefined],
			]),
		);
	}
}
