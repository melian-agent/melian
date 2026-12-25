import {
	Finding,
	type FindingInput,
	type FindingSource,
	lensLimits,
	maxEvidenceLocations,
	maxFindingTextBytes,
	maxPathBytes,
	maxSnippetBytes,
	recordLimit,
	snippetHash,
} from "@melian-agent/core";
import { expect, it } from "vitest";
import { ReviewRecords } from "../src/review-records.ts";

// Issue #635: every bound at its most at once, so no honest lens meets the store's limit by its findings alone.
const source: FindingSource = { check: "lens.trust-boundary-probes", version: "0123456789ab@careful" };

// A path of the most bytes, in characters a URI writes in the most: three for each byte. `index` tells them apart.
function path(index: number): string {
	const end = String(index).padStart(6, "0");
	return `${"é".repeat((maxPathBytes - end.length) / 2)}${end}`;
}

function worst(index: number): Finding {
	// JSON writes a quote in two bytes, so each snippet is at its cap with half as many characters.
	const snippet = '"'.repeat(maxSnippetBytes / 2);
	const file = path(index * 100);
	const cited = Array.from({ length: maxEvidenceLocations }, (_, each) => path(index * 100 + each + 1));
	const what = "w".repeat(1000);
	const scenario = "s".repeat(2000);
	// What the four fields leave of the bound once the headline's copy, the scenario and each field's quotes are taken.
	const left = maxFindingTextBytes - 2 * (what.length + 2) - (scenario.length + 2) - 2 * 2;
	const input: FindingInput = {
		rule: "melian/other-defect:trust-boundary-probes",
		message: what,
		file,
		startLine: 1_000_000,
		endLine: 1_000_059,
		snippet,
		occurrence: 1000,
		cause: "affected",
		severity: "P1",
		explanation: { what, whyHere: "y".repeat(Math.ceil(left / 2)), whatToDo: "f".repeat(Math.floor(left / 2)) },
		failureScenario: scenario,
		trigger: {
			file: cited[0]!,
			index: 1000,
			snippet,
			proof: cited.map((each) => ({ file: each, hash: snippetHash(each) })),
		},
		evidence: cited.map((each) => ({
			file: each,
			startLine: 1_000_000,
			endLine: 1_000_059,
			role: "cause" as const,
			revision: "base" as const,
			deleted: true,
			proves: true,
			snippet,
		})),
		source,
	};
	return Finding.create(input);
}

it("holds the most findings a lens may report, each at every bound and with every file it cites, in one record", () => {
	const entry = { mode: "100644", oid: "f".repeat(64) };
	const sightings = Array.from({ length: lensLimits.maxFindings }, (_, index) => {
		const finding = worst(index);
		return {
			finding: finding.toJSON(),
			cited: finding.cited().map((each) => ({ path: each, base: entry, head: entry })),
		};
	});
	expect(new Set(sightings.map(({ finding }) => finding.properties.id)).size).toBe(64);
	expect(sightings[0]!.cited).toHaveLength(1 + maxEvidenceLocations);

	const { bytes } = ReviewRecords.of("range-0123456789abcdef", { base: "a".repeat(64), head: "b".repeat(64) }).lens(
		{
			name: "trust-boundary-probes",
			version: "0123456789ab",
			level: "careful",
			request: "c".repeat(64),
			probe: false,
		},
		{ status: "done", capped: lensLimits.maxFindings },
		sightings,
	);

	const size = Buffer.byteLength(bytes);
	expect(size).toBeLessThanOrEqual(recordLimit);
	// The text, the snippets and one copy of each path are really there, so the bounds and not the fixture hold the size.
	expect(size).toBeGreaterThan(64 * (maxFindingTextBytes + 12 * maxSnippetBytes + 25 * maxPathBytes));
});
