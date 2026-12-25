import { defaultConfig, Finding, Revision } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	openHarness,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { expect, it } from "vitest";
import { AdjudicationTask, adjudicationInput, readVerdict } from "../src/adjudication.ts";
import { replaceCheckFindings } from "../src/findings.ts";
import { ReviewIndex } from "../src/review-index.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);

function reported(lens: string) {
	return Finding.create({
		rule: `${lens}/wrong-result`,
		message: `${lens} found it.`,
		file: "src/a.ts",
		startLine: 1,
		snippet: "return one + two;",
		occurrence: 1,
		cause: "introduced",
		severity: "P1",
		explanation: { what: "It is wrong.", whyHere: "The change adds it.", whatToDo: "Fix it." },
		failureScenario: "A caller gets the wrong result.",
		evidence: [{ file: "src/a.ts", startLine: 1, role: "cause", revision: "head", snippet: "return one + two;" }],
		source: { check: `lens.${lens}`, version: "1" },
	});
}

// A dismissal can leave a merged finding with one report its verifier was asked about and one it was not.
it("leaves a merged finding owed and uncapped when only one of its reports was asked about", async () => {
	const reports = [reported("one"), reported("other")];
	const fake = createFakeModels();
	const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createReviewRegistry() });
	try {
		const root = await harness.root(context);
		const revision = Revision.key({ base, head });
		const checks = ["lens.one", "lens.other"].map((name) => ({ name, status: "ran" as const, version: "1" }));
		const input = adjudicationInput({
			root: root.id,
			repoRoot: "/nowhere",
			base,
			head,
			policy: undefined,
			run: null,
			config: defaultConfig,
			manifest: checks.map(({ name }) => name),
			checks,
			findingsVersion: 0,
			allowSkip: [],
			producers: checks.map(({ name }) => ({ check: name })),
			origin: { kind: "range" },
			lenses: [],
			asked: [reports[0]!.properties.id],
		});
		const task = await root.commit(async (tx) => {
			for (const report of reports)
				await replaceCheckFindings(tx, root.id, report.properties.source.check, revision, [report]);
			const created = await tx.createTask(AdjudicationTask, input, { ownership: { kind: "conversation" } });
			(await tx.doc(ReviewIndex, root.id)).reviews[revision] = {
				task: created,
				lenses: [],
				adjudication: { task: created, input: "{}" },
			};
			return created;
		}, context);
		await harness.waitForTask(task, context);

		const verdict = (await readVerdict(harness, root.id, revision, context))!;
		const [shown] = Object.values(verdict.findings).flat();
		expect(shown!.properties.alsoReportedAs).toHaveLength(1);
		expect(verdict.status).toBe("not-reviewed");
		expect(verdict.notRun).toContainEqual(expect.objectContaining({ name: "verifier" }));
		expect(verdict.findings.advisory).toEqual([]);
	} finally {
		await harness.close(context);
	}
});
