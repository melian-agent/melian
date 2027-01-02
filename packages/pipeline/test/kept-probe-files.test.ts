import {
	Changeset,
	Lens,
	type LensPayload,
	loadConfig,
	MemoryRecordStore,
	reviewPayloads,
	SharedRecord,
} from "@melian-agent/core";
import { createMemoryStorage, openReviewHarness, reviewChangeset } from "@melian-agent/pipeline";
import {
	createFakeModels,
	fauxAssistantMessage,
	fauxToolCall,
	type ScriptedReply,
	scriptConversations,
	textOf,
	unconfinedSandbox,
	type VerifierScript,
} from "@melian-agent/pipeline/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import type { CarriedInput } from "../src/carried.ts";
import { verifierMarker } from "../src/verification-instructions.ts";
import { baseAndHead, commit, isolatedGitEnv, removeRepository } from "./fixtures/repo.ts";

const call = (name: string, args: Record<string, unknown>) =>
	fauxAssistantMessage(fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1]), { stopReason: "toolUse" });
const answer = (value: number) => `export const answer = () => ${value};\n`;
const policy = `tiers:
  full: [lens.trust-boundary]
lenses:
  trust-boundary:
    level: { floor: deep, ceiling: deep }
models:
  heavy: { model: faux/faux-1 }
`;
const attack = { target: "answer", reason: "it may be wrong", passing: "it prints 2", failing: "it prints 1" };
// Fails on any answer but the one its file names, and without that file.
const script = `import { readFileSync } from "node:fs";
import { join } from "node:path";
const wanted = readFileSync(new URL("./wanted.txt", import.meta.url), "utf8");
const { answer } = await import(join(process.cwd(), "src/a.mjs"));
console.log("wanted", wanted, "got", answer());
process.exit(String(answer()) === wanted ? 0 : 1);
`;
const proving: ScriptedReply[] = [
	call("run_probe", { attack: 1, script, files: [{ path: "wanted.txt", text: "2" }] }),
	(messages) =>
		call("report_finding", {
			file: "src/a.mjs",
			line: 1,
			rule: "path-traversal",
			severity: "P1",
			explanation: { what: "the answer is 1", why: "a caller wants 2", fix: "answer 2" },
			failureScenario: "answer() returns 1",
			evidence: [{ file: "src/a.mjs", line: 1, role: "cause" }],
			probe: /probe (p[0-9]+)/.exec(messages.map(textOf).at(-1)!)![1]!,
		}),
	fauxAssistantMessage("Done."),
];

// Fails once `headProbes` in `src/review.ts` runs a kept script without its files.
it("runs an earlier report's script again with the files it was kept with", { timeout: 60_000 }, async () => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	const repo = baseAndHead({ "melian.yaml": policy, "src/a.mjs": answer(0) }, { "src/a.mjs": answer(1) });
	onTestFinished(() => {
		vi.unstubAllEnvs();
		removeRepository(repo);
	});
	const store = new MemoryRecordStore({ payloads: reviewPayloads });
	const round = async (prober: ScriptedReply[], verifier: VerifierScript, carried?: CarriedInput) => {
		const fake = createFakeModels();
		const harness = await openReviewHarness(createMemoryStorage(), fake.review, {
			retry: false,
			probeSandbox: unconfinedSandbox(),
		});
		onTestFinished(() => harness.close());
		const requests = scriptConversations(
			fake,
			[
				{
					match: "Your role at this level: the attack planner",
					replies: [
						call("read_diff", { paths: ["src/a.mjs"] }),
						call("record_plan", { attacks: [attack] }),
						fauxAssistantMessage("Planned."),
					],
				},
				{ match: "You are the prober for the trust-boundary lens", replies: prober },
			],
			verifier,
		);
		const changeset = await Changeset.resolve(repo, "main...feature");
		const source = { kind: "revision", commit: changeset.revision.base } as const;
		const reviewed = reviewChangeset({
			harness,
			changeset,
			policy: source,
			config: (await loadConfig(repo, source, ".")).config,
			lenses: (await Lens.builtins())
				.filter(({ name }) => name === "trust-boundary")
				.map((lens) =>
					Lens.from({ ...lens.toJSON(), levels: { ...lens.levels, deep: { ...lens.level("deep"), probe: {} } } }),
				),
			standards: [],
			models: fake.review,
			checks: [],
			records: store,
			writer: { trusted: true, by: "reviewer" },
			...(carried === undefined ? {} : { owed: { rows: [], hash: "a".repeat(64), basis: null, carried } }),
		});
		// A verdict from earlier records needs the store's own answer, which this test leaves out. What the verifier is shown
		// is settled before that, and the test reads nothing else of it.
		await (carried === undefined ? reviewed : reviewed.catch(() => undefined));
		const asked = (requests[verifierMarker] ?? [])[0]!.map(textOf).join("\n");
		return { asked, stored: await store.list(changeset.id) };
	};

	const { stored } = await round(proving, {});
	const record = stored.find(
		({ kind, payload }) => kind === "lens" && (payload as unknown as LensPayload).sightings[0]?.probes !== undefined,
	)!;
	const [{ finding, cited }] = (record.payload as unknown as LensPayload).sightings as [LensPayload["sightings"][0]];
	const { id } = (finding as { properties: { id: string } }).properties;
	commit(repo, { "src/a.mjs": answer(2) });
	const sighting = { record: SharedRecord.parseEnvelope(record).id, finding, cited };
	const { asked } = await round(
		[call("skip_attack", { attack: 1, reason: "nothing to try" }), fauxAssistantMessage("Done.")],
		{ [id]: { verdict: "refuted", evidence: [{ file: "src/a.mjs", line: 1, role: "cause" }] } },
		{
			candidates: [{ id, sightings: [sighting], answers: [] }],
			records: [record],
			relied: [],
		} as unknown as CarriedInput,
	);
	expect(asked).toContain(
		"at the present head it passed, exiting 0, after 2 earlier passes, and printed:\nwanted 2 got 2",
	);
	expect(asked).toContain("where it was found, it failed, exiting 1 and printed:\nwanted 2 got 1");
});
