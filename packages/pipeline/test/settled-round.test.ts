import { defaultConfig, Finding, type StoredFinding, snippetHash } from "@melian-agent/core";
import { expect, it } from "vitest";
import type { CoverageAnswer, SettledSighting } from "../src/coverage-reader.ts";
import {
	type CountedSighting,
	type CoveringDismissal,
	closedAt,
	countedSightings,
	type DismissalSince,
	dismissedAs,
	dismissedSince,
	fingerprinted,
	owing,
	settle,
	unsettledBy,
} from "../src/settled-round.ts";

type Fields = {
	rule?: string;
	line?: number;
	severity?: "P0" | "P1" | "P2" | "P3";
	check?: string;
	version?: string;
	trigger?: string;
};
const reported = (fields: Fields = {}): StoredFinding =>
	Finding.create({
		rule: fields.rule ?? "wrong-result",
		message: "Wrong result",
		file: "a.ts",
		startLine: fields.line ?? 5,
		snippet: "a five",
		occurrence: 0,
		severity: fields.severity ?? "P1",
		cause: "introduced",
		failureScenario: "A caller gets the wrong result.",
		explanation: { what: "Wrong", whyHere: "Here", whatToDo: "Fix it" },
		...(fields.trigger === undefined ? {} : { trigger: { file: "a.ts", index: 0, snippet: fields.trigger } }),
		source: {
			check: fields.check ?? "lens.correctness",
			...(fields.version === "" ? {} : { version: fields.version ?? "0123456789ab@careful" }),
		},
	}).toJSON();
const idOf = ({ properties }: StoredFinding) => properties.id;
const dismissal = (fields: Partial<CoveringDismissal> = {}): CoveringDismissal => ({
	by: "maintainer",
	reason: "Handled.",
	at: "2026-12-25T00:00:00.000Z",
	kind: "false-positive",
	trigger: { hash: snippetHash(""), proof: [] },
	...fields,
});
const counted = (
	sighting: StoredFinding,
	state: CountedSighting["state"],
	fields: Partial<CountedSighting> = {},
): CountedSighting => ({
	sighting,
	state,
	record: "c".repeat(64),
	regions: Finding.from(sighting).regions(),
	dismissals: [],
	...fields,
});
const configFor = () => defaultConfig;

it("counts what the answer settled, and another check's report as dismissed only when a dismissal covers it", () => {
	const [first, covered, open] = [reported(), ...["static.tsc", "guardrails"].map((check) => reported({ check }))];
	const made = dismissal({ record: "d".repeat(64) });
	const settled = { ...counted(first!, "verified"), finding: "f".repeat(64) } as unknown as SettledSighting;
	const answer = {
		settled: [settled],
		covering: (finding: Finding) => (finding.properties.source.check === "static.tsc" ? [made] : []),
	} as unknown as CoverageAnswer;

	const regions = Finding.from(first!).regions();
	expect(countedSightings(answer, [covered!, open!])).toEqual([
		counted(first!, "verified"),
		{ sighting: covered, state: "dismissed", regions, dismissals: [made] },
		{ sighting: open, state: "reported", regions, dismissals: [] },
	]);
});

const since = (sighting: StoredFinding, fields: Partial<DismissalSince> = {}): DismissalSince => ({
	...dismissal(),
	finding: idOf(sighting),
	sighting,
	...fields,
});

it("closes by a dismissal made since only a report of its finding, on lines it answered, under its trigger", () => {
	const answered = reported();
	const claim = { id: idOf(answered) } as unknown as NonNullable<CountedSighting["claim"]>;
	const before = dismissal({ record: "b".repeat(64) });
	const made = since(answered);
	const kept = [
		counted(reported({ rule: "other-result" }), "verified"),
		counted(reported({ line: 9 }), "verified"),
		counted(reported({ trigger: "another line" }), "verified"),
		(({ regions: _, ...touched }) => touched)(counted(answered, "open")),
	];

	expect(
		dismissedSince([counted(answered, "verified", { claim, dismissals: [before] }), ...kept], [made], []),
	).toEqual([counted(answered, "dismissed", { dismissals: [before, made] }), ...kept]);
});

it("reads a finding dismissed only when a dismissal covers each of its reports, by the latest of them", () => {
	const [first, second] = [reported(), reported({ line: 9 })];
	const [early, late] = [
		dismissal({ record: "a".repeat(64), at: "2026-12-24T00:00:00.000Z", reason: "Early." }),
		dismissal({ record: "b".repeat(64), reason: "Late." }),
	];
	const covering = (lines: Readonly<Record<number, CoveringDismissal[]>>) =>
		({ covering: (finding: Finding) => lines[finding.regions()[0]!.startLine] ?? [] }) as unknown as CoverageAnswer;
	const finding = Finding.from(first);
	const locally = closedAt(covering({ 5: [early] }), finding, [first]);

	const both = closedAt(covering({ 5: [late], 9: [early] }), finding, [first, second]);
	expect([both.properties.status, both.properties.dismissal!.reason]).toEqual(["dismissed", "Late."]);
	expect(closedAt(covering({ 5: [late] }), finding, [first, second])).toBe(finding);
	expect(closedAt(covering({}), finding, [])).toBe(finding);
	const reopened = closedAt(covering({}), locally, [first]);
	expect(locally.properties.status).toBe("dismissed");
	expect(reopened.toJSON()).toEqual(finding.toJSON());
});

it("fingerprints one report of each path, rule and producer, whatever closes it", () => {
	const all = [
		counted(reported(), "dismissed"),
		counted(reported({ line: 9 }), "verified"),
		counted(reported({ rule: "other-result" }), "refuted"),
		counted(reported({ version: "0123456789ab@quick" }), "advice"),
		counted(reported({ check: "guardrails", version: "" }), "reported"),
	];

	expect(
		fingerprinted(all).map(({ ruleId, properties }) => [ruleId, properties.source.check, properties.source.version]),
	).toEqual([
		["wrong-result", "lens.correctness", "0123456789ab@careful"],
		["other-result", "lens.correctness", "0123456789ab@careful"],
		["wrong-result", "lens.correctness", "0123456789ab@quick"],
		["wrong-result", "guardrails", undefined],
	]);
});

it("says what an answer owes: a merge base first, then its first owed file", () => {
	const row = (key: string, owed: boolean) => ({ key, lens: "correctness", owed, reasons: ["noRecord", "partial"] });
	const answer = (mergeBases: string, ...rows: object[]) =>
		({ mergeBases, rows, findings: [] }) as unknown as CoverageAnswer;

	expect(owing(answer("none", row("a.ts", true)))).toBe("shares no merge base with its base");
	expect(owing(answer("one", row("a.ts", false), row("b.ts", true), row("c.ts", true)))).toBe(
		"still owes b.ts to lens.correctness (noRecord, partial)",
	);
	expect(owing(answer("one", row("a.ts", false)))).toBeUndefined();
	const owed = { ...row("a.ts", true), reasons: ["changedFinding"], records: { changedFinding: ["2"] } };
	const finding = (id: string, record: string, awaits: string) => ({ id, open: [{ record }], awaits });
	const findings = [finding("f1", "1", "person"), finding("f2", "2", "read")];
	expect(owing({ ...answer("one", owed), findings } as unknown as CoverageAnswer)).toBe(
		"still owes a.ts to lens.correctness (changedFinding). Finding f2 is open: a verifier said it is gone, and its lens has not read the file again since; melian review <range|#pr> --owed-from <store> has it read",
	);
});

it("names the first finding left open and each record that holds it open, in any order of the reports", () => {
	const [one, other] = [reported(), reported({ rule: "other-result" })].sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1));
	const all = [
		counted(one!, "verified", { record: "0" }),
		counted(one!, "open", { record: "2" }),
		counted(one!, "open", { record: "1" }),
		counted(one!, "open", { record: "2" }),
		counted(other!, "open", { record: "3" }),
	];

	for (const each of [all, all.toReversed()])
		expect(unsettledBy(each)).toBe(
			`leaves finding ${idOf(one!)} undecided while 1, 2 stays open: no answer settles it; melian coverage <range|#pr> --records <store> says what it waits for`,
		);
	expect(unsettledBy([counted(one!, "verified"), counted(other!, "reported")])).toBeUndefined();
});

const judging = (sighting: StoredFinding, verdict: "confirmed" | "refuted") =>
	counted(sighting, verdict === "refuted" ? "refuted" : "verified", {
		claim: {
			id: idOf(sighting),
			source: sighting.properties.source,
			verification: { verdict, reason: "Read it.", executor: "llm", model: "fake/heavy", version: "1" },
		},
	});
const said = (all: readonly CountedSighting[]) => {
	const { findings, advice, dismissals } = settle(all, configFor);
	return [findings.map(({ properties }) => [properties.status, properties.severity]), [...advice], dismissals];
};

it("lets no dismissed or refuted report speak over a live one, nor advice over a judged one it does not outrank", () => {
	const [p0, p1, p3] = [reported({ severity: "P0" }), reported(), reported({ severity: "P3" })];
	const record = "d".repeat(64);
	const closed = (sighting: StoredFinding) => counted(sighting, "dismissed", { dismissals: [dismissal({ record })] });
	const id = idOf(p1);

	for (const [all, speaks, advised] of [
		[[closed(p0), judging(p3, "confirmed")], "P3", []],
		[[judging(p0, "refuted"), judging(p3, "confirmed")], "P3", []],
		[[counted(p0, "advice"), judging(p1, "confirmed")], "P1", []],
		// Only advice is capped, so a report still open outranks one confirmed lower.
		[[counted(p0, "open"), judging(reported({ severity: "P2" }), "confirmed")], "P0", []],
		// Both advisory, so severity decides.
		[[counted(p0, "advice"), judging(p3, "confirmed")], "P0", [id]],
	] as const)
		for (const each of [all, all.toReversed()]) {
			expect(said(each)).toEqual([[["new", speaks]], advised, []]);
		}
	expect(said([counted(p1, "advice")])).toEqual([[["new", "P1"]], [id], []]);
	expect(said([closed(p0), closed(p3)])).toEqual([[["dismissed", "P0"]], [], [record]]);
	const refuted = settle([closed(p0), judging(p1, "refuted")], configFor);
	expect([refuted.findings.map((finding) => finding.refuted()), refuted.dismissals]).toEqual([[true], []]);
});

it("lets a refuted report a trust floor holds speak over a live one that asks for less", () => {
	const spoken = (rule: string) => {
		const all = [
			judging(reported({ rule, severity: "P1" }), "refuted"),
			judging(reported({ rule, severity: "P3" }), "confirmed"),
		];
		const [one, other] = [all, all.toReversed()].map((each) => settle(each, configFor).findings);
		expect(other).toEqual(one);
		return one!.map((finding) => [finding.properties.severity, finding.refuted()]);
	};

	expect(spoken("untested-behaviour")).toEqual([["P1", true]]);
	expect(spoken("wrong-result")).toEqual([["P3", false]]);
});

it("gives the findings in ID order, each spoken for by its live reports alone, whichever producer closed one", () => {
	const quick = reported({ version: "0123456789ab@quick", severity: "P0" });
	const [live, other] = [judging(reported(), "confirmed"), judging(reported({ rule: "other-result" }), "confirmed")];
	const alone = settle([live, other], configFor).findings.map((finding) => finding.toJSON());
	const advised = counted(reported({ version: "0123456789ab@light" }), "advice");
	const all = [live, judging(quick, "refuted"), advised, other];

	expect(alone.map(({ properties }) => properties.id)).toEqual([idOf(live.sighting), idOf(other.sighting)].sort());
	for (const each of [all, all.toReversed()])
		expect(settle(each, configFor).findings.map((finding) => finding.toJSON())).toEqual(alone);
});

it("gives a dismissed finding its latest dismissal, and of two made at one time the greater record", () => {
	const sighting = reported();
	const reasonOf = (...made: CoveringDismissal[]) => {
		const { findings, dismissals } = settle([counted(sighting, "dismissed", { dismissals: made })], configFor);
		return [findings[0]!.properties.dismissal!.reason, dismissals];
	};
	const early = dismissal({ record: "f", at: "2026-12-24T00:00:00.000Z", reason: "Early." });
	const [less, greater] = [
		dismissal({ record: "1", reason: "Less." }),
		dismissal({ record: "2", reason: "Greater." }),
	];
	const local = dismissal({ reason: "Local.", at: "2026-12-26T00:00:00.000Z" });

	for (const made of [
		[early, less, greater],
		[greater, less, early],
	])
		expect(reasonOf(...made)).toEqual(["Greater.", ["2"]]);
	expect(reasonOf(early, local)).toEqual(["Local.", []]);
	expect(reasonOf(local, { ...local, reason: "Made with it." })).toEqual(["Local.", []]);
});

it("keeps every field of the dismissal that closes a finding", () => {
	const mitigated = dismissal({ kind: "mitigated-elsewhere", mitigatedBy: ["guard.ts"], record: "1" });
	const [finding] = settle([counted(reported(), "dismissed", { dismissals: [mitigated] })], configFor).findings;

	expect(finding!.properties.dismissal).toEqual({
		by: "maintainer",
		reason: "Handled.",
		at: "2026-12-25T00:00:00.000Z",
		kind: "mitigated-elsewhere",
		mitigatedBy: ["guard.ts"],
	});
	const { kind: _, ...unnamed } = dismissal();
	expect(dismissedAs(unnamed, Finding.from(reported())).properties.dismissal).toStrictEqual({
		by: "maintainer",
		reason: "Handled.",
		at: "2026-12-25T00:00:00.000Z",
	});
});

it("names the dismissal records it applied in ID order", () => {
	const [first, second] = [reported(), reported({ rule: "other-result" })].sort((a, b) =>
		idOf(a) < idOf(b) ? -1 : 1,
	);
	const closed = (sighting: StoredFinding, record: string) =>
		counted(sighting, "dismissed", { dismissals: [dismissal({ record })] });

	expect(settle([closed(first!, "2"), closed(second!, "1")], configFor).dismissals).toEqual(["1", "2"]);
});
