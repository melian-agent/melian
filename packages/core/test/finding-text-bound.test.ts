import {
	canonicalJson,
	envelopeAllowance,
	Finding,
	findingTextRefusal,
	Lens,
	type LensError,
	lensLimits,
	maxFindingTextBytes,
	maxSnippetBytes,
	maxVerdictTextBytes,
	parseLensFile,
	recordLimit,
	SightingBudget,
	snippetHash,
	verdictTextRefusal,
} from "@melian-agent/core";
import { afterEach, describe, expect, it } from "vitest";
import { evalInput } from "./fixtures/findings.ts";
import { gitIn, lines, removeDirectory, temporaryDirectory, writeFiles } from "./fixtures/repo.ts";

// The bytes one string takes in a stored record, as the store measures it.
const stored = (text: string) => Buffer.byteLength(canonicalJson(text));

const text = (what: string, why = "w", fix = "f", failureScenario = "s") => ({
	explanation: { what, why, fix },
	failureScenario,
});

// The text of a finding whose four fields together take exactly `bytes` as stored, `what` counted twice.
function atBytes(bytes: number) {
	// `what` is stored twice, so each copy takes about half of what `why` and the scenario leave; the fix takes the rest.
	const left = bytes - stored("w") - stored("s");
	const half = Math.floor((left - stored("f")) / 2);
	return text("x".repeat(half - 2), "w", "f".repeat(left - 2 * half - 2), "s");
}

describe("the bound on a finding's text", () => {
	it("measures each field as the store writes it, so an escaped character counts as its escape", () => {
		// "é" is two bytes of UTF-8; U+0001 is one byte of UTF-8 and six of JSON, \u0001.
		const accented = findingTextRefusal(text("é".repeat(maxFindingTextBytes)));
		const control = findingTextRefusal(text("\u0001".repeat(Math.ceil(maxFindingTextBytes / 12) + 1)));
		expect(accented).toContain(`explanation.what ${2 * stored("é".repeat(maxFindingTextBytes))} bytes`);
		expect(control).toBeDefined();
		// The same number of plain characters, which JSON writes one byte each, passes.
		expect(findingTextRefusal(text("a".repeat(Math.ceil(maxFindingTextBytes / 12) + 1)))).toBeUndefined();
	});

	it("counts what twice, since a finding stores it as its headline and in its explanation", () => {
		const half = "x".repeat(maxFindingTextBytes / 2);
		expect(findingTextRefusal(text(half))).toBeDefined();
		expect(findingTextRefusal(text("x", "w", half))).toBeUndefined();
	});

	it("accepts text of exactly the bound and refuses one byte more", () => {
		const at = atBytes(maxFindingTextBytes);
		const over = { ...at, failureScenario: "ss" };
		const total = (each: typeof at) =>
			2 * stored(each.explanation.what) +
			stored(each.explanation.why) +
			stored(each.explanation.fix) +
			stored(each.failureScenario);
		expect(total(at)).toBe(maxFindingTextBytes);
		expect(total(over)).toBe(maxFindingTextBytes + 1);
		expect(findingTextRefusal(at)).toBeUndefined();
		expect(findingTextRefusal(over)).toBeDefined();
	});

	it("says the total, the bound and the three largest fields, and quotes none of the text", () => {
		const secret = "SECRET-HEAD-TEXT";
		const refusal = findingTextRefusal({
			explanation: { what: secret.repeat(1000), why: secret.repeat(400), fix: secret },
			failureScenario: secret.repeat(100),
		})!;
		const what = 2 * stored(secret.repeat(1000));
		const why = stored(secret.repeat(400));
		const scenario = stored(secret.repeat(100));
		const total = what + why + stored(secret) + scenario;
		expect(refusal).toBe(
			`report_finding was not recorded: its text takes ${total} bytes as Melian stores it, and a finding may take ${maxFindingTextBytes}. The largest fields are explanation.what ${what} bytes (stored twice, as the headline too), explanation.why ${why} bytes and failureScenario ${scenario} bytes. Shorten them and report the finding again; it keeps its ID, and this report did not count against your findings budget.`,
		);
		expect(refusal).not.toContain("SECRET");
	});

	it("names fewer fields when fewer hold text worth naming, largest first, ties in field order", () => {
		const refusal = findingTextRefusal(text("x".repeat(maxFindingTextBytes)))!;
		expect(refusal).toContain(
			`The largest fields are explanation.what ${2 * stored("x".repeat(maxFindingTextBytes))} bytes (stored twice, as the headline too), explanation.why 3 bytes and explanation.fix 3 bytes.`,
		);
	});

	it("fits 64 findings at the bound, each with every snippet at its cap, in one record with room for its envelope", () => {
		expect(lensLimits.maxFindings).toBe(64);
		const snippet = "s".repeat(maxSnippetBytes);
		const findings = Array.from({ length: lensLimits.maxFindings }, (_, index) => {
			const { explanation, failureScenario } = atBytes(maxFindingTextBytes);
			const file = `packages/pipeline/src/a-typical-path-of-sixty-bytes-${String(index).padStart(4, "0")}.ts`;
			return Finding.create({
				...evalInput,
				file,
				snippet,
				occurrence: index,
				message: explanation.what,
				explanation: { what: explanation.what, whyHere: explanation.why, whatToDo: explanation.fix },
				failureScenario,
				trigger: { file, index: 0, snippet, hash: snippetHash(snippet) },
				evidence: Array.from({ length: 10 }, (_, line) => ({
					file,
					startLine: line + 1,
					role: "cause" as const,
					revision: "head" as const,
					snippet,
				})),
				source: { check: "lens.correctness", version: "1" },
			});
		});
		// The store's own budget for one record's sightings keeps every finding whole.
		const fitted = SightingBudget.checkRecord.fit(findings);
		expect(fitted.every((finding, index) => finding === findings[index])).toBe(true);
		const sightings = Buffer.byteLength(canonicalJson(findings.map((finding) => finding.toJSON())));
		expect(sightings + envelopeAllowance).toBeLessThanOrEqual(recordLimit);
	});
});

describe("the bound on a verdict's text", () => {
	const verdict = (reason: string, correction?: string, lowered?: string) => ({
		reason,
		...(correction === undefined ? {} : { correction }),
		...(lowered === undefined ? {} : { lower: { reason: lowered } }),
	});

	it("accepts a reason, correction and lowering of exactly the bound together, and refuses one byte more", () => {
		const third = Math.floor(maxVerdictTextBytes / 3);
		const reason = "r".repeat(third - 2);
		const correction = "c".repeat(third - 2);
		const lowered = "l".repeat(maxVerdictTextBytes - 2 * third - 2);
		expect(stored(reason) + stored(correction) + stored(lowered)).toBe(maxVerdictTextBytes);
		expect(verdictTextRefusal(verdict(reason, correction, lowered))).toBeUndefined();
		expect(verdictTextRefusal(verdict(`${reason}r`, correction, lowered))).toBeDefined();
	});

	it("counts the correction and the lowering's reason, each alone deciding", () => {
		const big = "x".repeat(maxVerdictTextBytes);
		expect(verdictTextRefusal(verdict("r", big))).toBeDefined();
		expect(verdictTextRefusal(verdict("r", undefined, big))).toBeDefined();
		expect(verdictTextRefusal(verdict("r"))).toBeUndefined();
	});

	it("measures escapes as stored, and says the sizes without quoting the text", () => {
		// 2000 characters, the schema's most, of a control character JSON writes in six bytes.
		const reason = "\u0001".repeat(2000);
		const correction = "\u0001".repeat(2000);
		const refusal = verdictTextRefusal(verdict(reason, correction))!;
		expect(refusal).toBe(
			`report_verdict was not recorded: its reason, correction and lowering take ${2 * stored(reason)} bytes as Melian stores them, and a verdict may take ${maxVerdictTextBytes}: reason ${stored(reason)} bytes, correction ${stored(correction)} bytes. Shorten them and report the verdict again.`,
		);
	});
});

describe("the cap on a lens's findings budget", () => {
	const security = ["name: security", "extends: correctness"];
	const caught = (content: string) => {
		try {
			parseLensFile("lenses/security/LENS.md", content);
		} catch (error) {
			return error as LensError;
		}
		throw new Error("parsed");
	};
	const lensFile = (frontMatter: string[]) => lines("---", ...frontMatter, "---", "Find what breaks.");

	it("accepts a budget of 64 findings and refuses 65, naming the file, the value and the cap", () => {
		expect(() => parseLensFile("LENS.md", lensFile([...security, "budget: { findings: 64 }"]))).not.toThrow();
		const top = caught(lensFile([...security, "budget: { findings: 65 }"]));
		expect(top).toMatchObject({ code: "invalidValue", field: "budget.findings" });
		expect(top.message).toBe(
			'lenses/security/LENS.md: lens security: "budget.findings" is 65; a lens may report at most 64 findings, so that its record fits the store',
		);
	});

	it("refuses 65 at a level too, naming the level", () => {
		expect(() =>
			parseLensFile("LENS.md", lensFile([...security, "levels:", "  deep: { budget: { findings: 64 } }"])),
		).not.toThrow();
		const level = caught(lensFile([...security, "levels:", "  deep: { budget: { findings: 65 } }"]));
		expect(level).toMatchObject({ code: "invalidValue", field: "levels.deep.budget.findings", level: "deep" });
	});

	describe("a head's lens file past the cap", () => {
		let repo = "";
		afterEach(() => removeDirectory(repo));

		it("changes nothing in a review whose lenses come from the base", async () => {
			repo = temporaryDirectory();
			gitIn(repo, "init", "--quiet");
			const at = (findings: number) => ({
				".melian/lenses/security/LENS.md": lensFile([...security, `budget: { findings: ${findings} }`]),
			});
			writeFiles(repo, at(8));
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "base");
			const base = gitIn(repo, "rev-parse", "HEAD");
			writeFiles(repo, at(1000));
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "head");
			const head = gitIn(repo, "rev-parse", "HEAD");
			const fromBase = await Lens.load(repo, { kind: "revision", commit: base }, ["src/a.ts"]);
			expect(fromBase.find((lens) => lens.name === "security")?.levels.careful.budget.findings).toBe(8);
			await expect(Lens.load(repo, { kind: "revision", commit: head }, ["src/a.ts"])).rejects.toMatchObject({
				code: "invalidValue",
				field: "budget.findings",
			});
		});
	});
});
