import { Changeset } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commit, createRepository, gitIn, removeRepository } from "../../pipeline/test/fixtures/repo.ts";
import { ReviewSource } from "../src/commands.ts";

const policy = "tiers:\n  full: [lens.correctness, lens.pay]\n";
const pay = [
	"---",
	"name: pay",
	"description: The payment code's own checks.",
	"tier: medium",
	"rules:",
	"  - id: lost-charge",
	"    description: A charge is lost.",
	"---",
	"You review payments.",
	"",
].join("\n");

let repo: string;
let base: string;

beforeEach(() => {
	repo = createRepository();
	// Only `src/pay/` defines the pay lens, so only a change under it loads that lens.
	base = commit(repo, {
		"melian.yaml": policy,
		"src/pay/.melian/lenses/pay/LENS.md": pay,
		"src/pay/charge.ts": "a\n",
	});
	gitIn(repo, "checkout", "--quiet", "-b", "feature");
	commit(repo, { "src/pay/charge.ts": "b\n" });
});

afterEach(() => removeRepository(repo));

async function account() {
	const changeset = await Changeset.resolve(repo, "main...feature");
	return ReviewSource.of(changeset, { kind: "revision", commit: base }).tierAccount();
}

describe("the tier account a pull request's stored round is held to", () => {
	it("loads the lenses of the folders the change reaches, so a folder's own lens is known", async () => {
		expect((await account()).filled([])).toEqual([]);
	});

	it("allows no lens a triage skip when no floor of skip allows it", async () => {
		const triage = { answers: [{ question: "correctness", chosen: "skip" }], inputCut: false };
		const records = [
			{ name: "lens.correctness", status: "skipped" as const },
			{ name: "lens.pay", status: "ran" as const },
		];
		expect((await account()).allowSkip({ records, triage })).toEqual([]);
	});
});
