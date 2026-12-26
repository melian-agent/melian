import { defaultConfig, Finding, Revision } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	openHarness,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { expect, it } from "vitest";
import {
	AdjudicationTask,
	type AdjudicationTaskInput,
	adjudicationInput,
	readVerdict,
	replacedReason,
} from "../src/adjudication.ts";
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

// What the task decides from `reports`, each its own check's, with `fields` laid over the input a review writes.
async function decided(reports: readonly Finding[], fields: Partial<AdjudicationTaskInput>) {
	const fake = createFakeModels();
	const harness = await openHarness(createMemoryStorage(), { models: fake.models, registry: createReviewRegistry() });
	try {
		const root = await harness.root(context);
		const revision = Revision.key({ base, head });
		const checks = reports.map(({ properties }) => ({
			name: properties.source.check,
			status: "ran" as const,
			version: "1",
		}));
		const input = {
			...adjudicationInput({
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
			}),
			...fields,
		};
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
		return (await readVerdict(harness, root.id, revision, context))!;
	} finally {
		await harness.close(context);
	}
}

// A dismissal can leave a merged finding with one report its verifier was asked about and one it was not.
it("leaves a merged finding owed and uncapped when only one of its reports was asked about", async () => {
	const reports = [reported("one"), reported("other")];

	const verdict = await decided(reports, { asked: [reports[0]!.properties.id] });

	const [shown] = Object.values(verdict.findings).flat();
	expect(shown!.properties.alsoReportedAs).toHaveLength(1);
	expect(verdict.status).toBe("not-reviewed");
	expect(verdict.notRun).toContainEqual(expect.objectContaining({ name: "verifier" }));
	expect(verdict.findings.advisory).toEqual([]);
});

it("caps a report its verifier was never asked about, which leaves the review reviewed", async () => {
	const { status, findings } = await decided([reported("one")], { asked: [] });

	expect([status, findings.advisory.length, findings.block.length]).toEqual(["findings", 1, 0]);
});

it("caps every report no verifier judged in a task an older Melian created, and none when its verifier never ran", async () => {
	const older = await decided([reported("one")], { verificationRan: true });
	const unasked = await decided([reported("one")], {});

	expect([older.status, older.findings.advisory.length, older.findings.block.length]).toEqual(["findings", 1, 0]);
	expect([unasked.status, unasked.findings.advisory.length, unasked.findings.block.length]).toEqual([
		"findings",
		0,
		1,
	]);
});

it("counts no report of a check another run has replaced in a round that names no basis", async () => {
	const lens = reported("one");
	const { ruleId: rule, properties } = lens;
	const replaced = Finding.create({
		rule: `static/${rule}`,
		message: "tsc found it.",
		file: "src/b.ts",
		startLine: 1,
		snippet: "return three;",
		occurrence: 1,
		cause: "introduced",
		severity: "P1",
		explanation: { what: "It is wrong.", whyHere: "The change adds it.", whatToDo: "Fix it." },
		source: { check: "static.tsc", version: "1" },
	});

	const verdict = await decided([replaced, lens], {
		asked: [],
		run: {
			identity: { base, head, tier: "full", policy: "d".repeat(16), task: 9_999 },
			request: "d".repeat(64),
		} as unknown as NonNullable<AdjudicationTaskInput["run"]>,
	});

	expect(
		Object.values(verdict.findings)
			.flat()
			.map((finding) => finding.properties.id),
	).toEqual([properties.id]);
	expect(verdict.notRun).toEqual([{ name: "static.tsc", status: "failed", reason: replacedReason }]);
});
