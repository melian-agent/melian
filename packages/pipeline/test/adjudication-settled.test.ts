import { type CheckRecord, defaultConfig, Finding, Revision } from "@melian-agent/core";
import {
	backgroundContext as context,
	createMemoryStorage,
	createReviewRegistry,
	openHarness,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { describe, expect, it, vi } from "vitest";
import {
	AdjudicationTask,
	adjudicationInput,
	readVerdict,
	replacedReason,
	VerdictDocument,
} from "../src/adjudication.ts";
import { FindingsDocument } from "../src/findings.ts";
import { ReviewIndex } from "../src/review-index.ts";
import type { CountedSighting } from "../src/settled-round.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const record = "c".repeat(64);

function reported(check: string, cause: "introduced" | "pre-existing" = "introduced") {
	return Finding.create({
		rule: `${check}/wrong-result`,
		message: `${check} found it.`,
		file: "src/a.ts",
		startLine: 1,
		snippet: `return ${check};`,
		occurrence: 1,
		cause,
		severity: "P1",
		explanation: { what: "It is wrong.", whyHere: "The change adds it.", whatToDo: "Fix it." },
		failureScenario: "A caller gets the wrong result.",
		evidence: [{ file: "src/a.ts", startLine: 1, role: "cause", revision: "head", snippet: `return ${check};` }],
		source: { check, version: "1" },
	});
}

const counted = (check: string, state: CountedSighting["state"]): CountedSighting => ({
	sighting: reported(check).toJSON(),
	state,
	...(check.startsWith("lens.") ? { record } : {}),
	dismissals: [],
});

// What the task decides for a round at a basis that counts `sightings`.
async function decided(
	sightings: readonly CountedSighting[],
	{
		owing,
		checks,
		earlier = [],
		run = null,
		stamped,
		unsettled = false,
	}: Partial<{
		// Whether the review named no basis, so the task reads the store's findings as they are.
		unsettled: boolean;
		owing: string;
		checks: CheckRecord[];
		earlier: string[];
		run: object | null;
		// Given the findings version the decision is stored at, though the store's findings have moved past the input's.
		stamped: (version: number) => void;
	}> = {},
) {
	const harness = await openHarness(createMemoryStorage(), {
		models: createFakeModels().models,
		registry: createReviewRegistry(),
	});
	try {
		const root = await harness.root(context);
		const revision = Revision.key({ base, head });
		const ran =
			checks ??
			sightings.map(({ sighting }) => ({
				name: sighting.properties.source.check,
				status: "ran" as const,
				version: "1",
			}));
		const input = adjudicationInput({
			root: root.id,
			repoRoot: "/nowhere",
			base,
			head,
			policy: undefined,
			run: run as null,
			config: defaultConfig,
			manifest: ran.map(({ name }) => name),
			checks: ran,
			findingsVersion: 0,
			allowSkip: [],
			producers: ran.map(({ name }) => ({ check: name })),
			origin: { kind: "range" },
			lenses: [],
			asked: [],
			settled: unsettled
				? undefined
				: {
						...(owing === undefined ? {} : { owing }),
						counted: structuredClone(sightings) as never,
						earlier: [...earlier],
					},
		});
		const task = await root.commit(async (tx) => {
			const created = await tx.createTask(AdjudicationTask, input, { ownership: { kind: "conversation" } });
			(await tx.doc(ReviewIndex, root.id)).reviews[revision] = {
				task: created,
				lenses: [],
				adjudication: { task: created, input: "{}" },
			};
			if (stamped !== undefined) (await tx.doc(FindingsDocument, root.id)).versions[revision] = 3;
			return created;
		}, context);
		await harness.waitForTask(task, context);
		stamped?.(
			await root.commit(
				async (tx) => (await tx.doc(VerdictDocument, root.id)).decisions![revision]!.findingsVersion,
				context,
			),
		);
		return (await readVerdict(harness, root.id, revision, context))!;
	} finally {
		await harness.close(context);
	}
}

const idsOf = (findings: readonly Finding[]) => findings.map(({ properties }) => properties.id);
const id = (check: string) => reported(check).properties.id;

describe("the verdict of a round at a basis, from the sightings it counts", () => {
	it("caps a report only advice speaks for, blocks on a verified one, and owes no verifier for either", async () => {
		const verdict = await decided([counted("lens.one", "advice"), counted("lens.other", "verified")]);

		expect([verdict.status, verdict.notRun]).toEqual(["findings", []]);
		expect(idsOf(verdict.findings.advisory)).toEqual([id("lens.one")]);
		expect(idsOf(verdict.findings.block)).toEqual([id("lens.other")]);
	});

	it("stores the findings version it was asked at, so a dismissal made meanwhile leaves it out of date, unlike a round with no basis", async () => {
		const stamped = vi.fn();
		await decided([counted("lens.one", "verified")], { stamped });
		await decided([counted("lens.one", "verified")], { stamped, unsettled: true });

		expect(stamped.mock.calls).toEqual([[0], [3]]);
	});

	it("reads not reviewed with what the answer still owes, before any open report", async () => {
		const verdict = await decided([counted("lens.one", "open")], { owing: "still owes src/a.ts to lens.one" });

		expect([verdict.status, verdict.notRun]).toEqual([
			"not-reviewed",
			[{ name: "records", status: "failed", reason: "the round still owes src/a.ts to lens.one" }],
		]);
	});

	it("reads not reviewed while a report is open, naming it, and still shows it", async () => {
		const verdict = await decided([counted("lens.one", "open")]);

		expect([verdict.status, verdict.notRun]).toEqual([
			"not-reviewed",
			[
				{
					name: "records",
					status: "failed",
					reason: `the round leaves finding ${id("lens.one")} undecided while ${record} stays open: no answer settles it; melian coverage '<range or #N>' --records <store> says what it waits for`,
				},
			],
		]);
		expect(idsOf(Object.values(verdict.findings).flat())).toEqual([id("lens.one")]);
	});

	it("counts no report of a check another run has replaced, and fails that check, keeping a failed one's own reason", async () => {
		const verdict = await decided([counted("static.tsc", "reported"), counted("lens.one", "verified")], {
			checks: [
				{ name: "static.tsc", status: "ran", version: "1" },
				{ name: "static.biome", status: "failed", reason: "Biome did not start" },
				{ name: "lens.one", status: "ran", version: "1" },
			],
			run: {
				identity: { base, head, tier: "full", policy: "d".repeat(16), task: 9_999 },
				request: "d".repeat(64),
			},
		});

		expect(idsOf(Object.values(verdict.findings).flat())).toEqual([id("lens.one")]);
		expect(verdict.notRun).toEqual([
			{ name: "static.tsc", status: "failed", reason: replacedReason },
			{ name: "static.biome", status: "failed", reason: "Biome did not start" },
		]);
	});

	it("lists a pre-existing report an earlier round made as carried, and any other as new", async () => {
		const sightings = [counted("lens.one", "verified"), counted("lens.other", "verified")].map((each) => ({
			...each,
			sighting: reported(each.sighting.properties.source.check, "pre-existing").toJSON(),
		}));
		const verdict = await decided(sightings, { earlier: [id("lens.one")] });

		expect([verdict.importance(id("lens.one")), verdict.importance(id("lens.other"))]).toEqual(["carried", "new"]);
	});
});
