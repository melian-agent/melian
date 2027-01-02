import {
	KeyedRequest,
	type LensProbingWording,
	lensProbingWording,
	maxVerdictTextBytes,
	type RecordJson,
} from "@melian-agent/core";
import { keyCoverage } from "@melian-agent/core/testing";
import { describe, expect, it } from "vitest";
import { codeVersion, melianInstall } from "../src/code-version.ts";
import { reportVerdict } from "../src/lens-tools.ts";
import { type ClaimProbe, evidenceWordingOf, probeClaimKey, rerunWording } from "../src/probing.ts";
import {
	candidateKey,
	type VerificationCandidate,
	type VerificationInput,
	verificationRequest,
} from "../src/verification.ts";
import { verifierVersion } from "../src/verification-instructions.ts";

const location = {
	file: "src/a.ts",
	startLine: 3,
	endLine: 4,
	role: "cause" as const,
	revision: "head" as const,
	deleted: true as const,
	proves: true as const,
	snippet: "x()",
};

const candidate: VerificationCandidate = {
	key: "lens.correctness@1@careful",
	state: {
		speaker: { properties: { id: "0123456789abcdef" }, message: { text: "speaker body" } } as never,
		claims: [
			{
				id: "0123456789abcdef",
				ruleId: "null-dereference",
				source: { check: "lens.correctness", version: "1@careful" },
				severity: "P1",
				failureScenario: "a null input throws",
				evidence: [location],
				verification: {
					verdict: "confirmed",
					reason: "it throws",
					executor: "llm",
					model: "openai/gpt",
					version: "v1",
				},
			},
		],
	},
	finder: "openai/gpt",
	route: [{ provider: "anthropic", modelId: "opus" }],
	thinking: "high",
	budget: { tokens: 300000, tools: 60 },
	decisionsAtBase: "decisions",
	designAtBase: { sections: "sections", files: "files" },
	fence: { coReported: false, silent: ["nit"] },
	reportedAt: { "0123456789abcdef lens.correctness@1@careful": "P1" },
	dismissed: [
		{ id: "fedcba9876543210", record: "1".repeat(64), failureScenario: "an old scenario", evidence: [location] },
	],
	dismissals: { fedcba9876543210: "identity" },
};

const sample: VerificationInput = {
	root: 7 as unknown as VerificationInput["root"],
	revision: { repoRoot: "/repo", nonce: "n".repeat(24), base: "a".repeat(40), head: "b".repeat(40), files: [] },
	version: "verifier-1",
	candidates: [candidate],
	reused: { "some-key": { status: "done", model: "openai/gpt" } },
};

const vary = (_path: string, value: unknown) =>
	Array.isArray(value) ? ["x"] : typeof value === "object" && value !== null ? { x: "x" } : undefined;

describe("verificationRequest", () => {
	it("holds the words on a probe's proof only when some candidate shows one", () => {
		const words = (...proofs: (readonly unknown[] | undefined)[]) => {
			const candidates = proofs.map((each) => ({
				...candidate,
				carried: { claim: { alone: true, ...(each === undefined ? {} : { proofs: each }) } },
			}));
			const { request } = verificationRequest({ ...sample, candidates: candidates as never });
			return (request as Record<string, unknown>).rerunWording;
		};
		expect(words(undefined)).toBeUndefined();
		expect(words(undefined, [])).toEqual({ ...rerunWording });
		expect((verificationRequest(sample).request as Record<string, unknown>).rerunWording).toBeUndefined();
	});

	it("keys every input but the root, the checkout, the nonce, the reused outcomes, the shown dismissals, the verdicts and the speaker's body", () => {
		const excluded = [
			"root",
			"revision.repoRoot",
			"revision.nonce",
			"reused",
			"candidates.0.dismissals",
			"candidates.0.state.claims.0.verification",
			"candidates.0.state.speaker.message",
		];
		const levelled: VerificationInput = {
			...sample,
			candidates: [
				{
					...candidate,
					route: [...candidate.route, { provider: "openai-codex", modelId: "gpt-c", thinking: "medium" }],
				},
			],
		};
		expect(keyCoverage(verificationRequest, levelled, { vary, excluded })).toEqual([]);
	});

	// Another host's dismissal of the same root is another record, so a verifier shown it judged under another ruling.
	it("keys each shown dismissal's record, so a request that differs only by one has another key", () => {
		const shownAs = (record: string): VerificationInput => ({
			...sample,
			candidates: [{ ...candidate, dismissed: [{ ...candidate.dismissed![0]!, record }] }],
		});
		expect(verificationRequest(shownAs("1".repeat(64))).key).toBe(verificationRequest(sample).key);
		expect(verificationRequest(shownAs("2".repeat(64))).key).not.toBe(verificationRequest(sample).key);
		expect(candidateKey(shownAs("2".repeat(64)).candidates[0]!)).not.toBe(candidateKey(candidate));
	});

	it("attaches a review with a fresh nonce to the same task", () => {
		const again = verificationRequest({ ...sample, revision: { ...sample.revision, nonce: "m".repeat(24) } });
		expect(again.key).toBe(verificationRequest(sample).key);
		expect(again.unkeyed).toEqual({ nonce: "m".repeat(24) });
		expect(again.producer).toBe("verification");
	});

	it("keys a verification under one configuration mode apart from the same verification under the other", () => {
		const under = (tree: "asWritten" | "sanitised") =>
			verificationRequest({ ...sample, revision: { ...sample.revision, tree } }).key;
		expect(under("asWritten")).not.toBe(under("sanitised"));
		expect(under("sanitised")).not.toBe(verificationRequest(sample).key);
	});

	it("attaches the same review from another checkout or storage to the same task", () => {
		const moved = verificationRequest({
			...sample,
			root: 8 as unknown as VerificationInput["root"],
			revision: { ...sample.revision, repoRoot: "/elsewhere/repo" },
		});
		expect(moved.key).toBe(verificationRequest(sample).key);
		expect(moved.request).not.toHaveProperty("root");
		expect(moved.request).not.toHaveProperty("revision.repoRoot");
	});

	// The probe reruns are what the verifier is shown of each claim's probe, so they are an input of its request.
	it("keys the probe reruns the verifier is shown, and a review with none as the empty value", () => {
		const ran = (exitCode: number) => ({
			result: { exitCode, signal: null, output: "out", truncated: false, timedOut: false },
			milliseconds: 5,
		});
		expect(verificationRequest(sample).request).toHaveProperty("reruns", {});
		const failed = verificationRequest(sample, { probe: ran(1) });
		expect(failed.request).toHaveProperty("reruns", { probe: ran(1) });
		expect(verificationRequest(sample, { probe: ran(0) }).key).not.toBe(failed.key);
		expect(verificationRequest(sample, { probe: { refused: "no sandbox" } }).key).not.toBe(failed.key);
		expect(verificationRequest(sample, {}).key).toBe(verificationRequest(sample).key);
	});

	it("keys the tools and the prompt the verifier is given", () => {
		const { text } = verificationRequest(sample).request as {
			text: { tools: { name: string }[]; prompt: string };
		};
		expect(text.tools.map(({ name }) => name)).toEqual(["read_file", "search", "list_files", "report_verdict"]);
		for (const tool of text.tools)
			expect(tool).toEqual({
				name: tool.name,
				description: expect.stringMatching(/\S/),
				parameters: expect.objectContaining({ type: "object" }),
			});
		const [lines] = text.prompt.split("\n\n## Claim c1's probe");
		const alone =
			"Claim <label> finding <id>, reported at P1. An earlier round reported it, at an earlier head. Judge it against the present head.";
		const beside =
			"Claim <label> finding <id>, reported at P1. An earlier round reported it too, at an earlier head. Judge it against the present head.";
		const answers = "Your one verdict answers for them all, so refute the claim only when every text is wrong.";
		const naming =
			"before that the problem was there. To refute the claim, give evidence locations at the head, with the role cause, on lines new since each such answer. None is needed for an answer whose every report cites a line deleted since, which moving a line does not do.";
		expect(lines!.split("\n\n").slice(-10)).toEqual([
			"Claim c1 finding <id>, reported at P1",
			"Claim c2 finding <id>",
			alone,
			`${alone} The claim comes with 1 further text an earlier round gave it. ${answers} A verifier said once ${naming}`,
			`${alone} The claim comes with 2 further texts an earlier round gave it. ${answers} A verifier said 2 times ${naming}`,
			// An earlier report whose text is this round's own needs no word of its own.
			"Claim <label> finding <id>, reported at P1",
			`${beside} The claim comes with 1 further text an earlier round gave it. ${answers} A verifier said once ${naming}`,
			`${beside} The claim comes with 2 further texts an earlier round gave it. ${answers} A verifier said 2 times ${naming}`,
			// Unless a verifier once said its problem was there, which a refutation must answer.
			`${beside} A verifier said once ${naming}`,
			"Dismissed d1 finding <id>",
		]);
	});

	it("keys the bound on a verdict's text, so a verifier is asked again under a new one", () => {
		const before = verificationRequest(sample);
		expect((before.request as { text: { verdictTextBytes: number } }).text.verdictTextBytes).toBe(
			maxVerdictTextBytes,
		);
		const tool = reportVerdict as { textBytes: number };
		try {
			tool.textBytes = maxVerdictTextBytes + 1;
			expect(verificationRequest(sample).key).not.toBe(before.key);
		} finally {
			tool.textBytes = maxVerdictTextBytes;
		}
		expect(verificationRequest(sample).key).toBe(before.key);
	});

	// Round two of pull request #436: the headings around the base decisions and design, and the bodies' prefixes, were
	// shown to the verifier and keyed nowhere, so a changed heading reused a verification made under the old one.
	it("keys the headings and body prefixes the verifier is shown", () => {
		const keyed = JSON.stringify(verificationRequest(sample).request);
		for (const fragment of [
			"## Decisions at base\\n",
			"## Design sections at base\\n",
			"## Design files at base\\n",
			"Claim c1\\n",
			"Dismissed d1\\n",
			"Claim c1, as an earlier round reported it\\n",
			"Claim c1, what changed since it was reported or judged\\n",
			"Claim c1, as a verifier answered it at <head>\\n",
		])
			expect(keyed).toContain(fragment);
	});
});

// Written by main's code at 512c8ae2, before lenses had probing wording of their own: a verification with no claim
// that rests on a probe is asked under the key, and the verifier's version, it had then. Issue #488 moved the key once,
// by adding the fresh failover wording, and issue #437 once more, by adding the build that judges it. A candidate with a
// dismissed root now keys that root's dismissal record, so only a candidate with none keeps, less the build, the key
// main's code gives it. Issue #493 changed the shared evidence wording on purpose, for a probe that ended with no record
// of how and one that exited 125, so these values moved again. Issue #655 changed the verifier's instructions, and so
// its version and the key, once more, and issue #688 did again by letting the verifier state "none". Issue #674 moved the
// key again, by offering the verifier's read tools a dependency argument. Issue #901 moved it by adding the words that
// say a claim's report, or a further text of it, came from an earlier round. Issue #635 moved it by the bound on a
// verdict's text, and left the version alone. Issue #895 moved both, by asking about a finding again after its code changed.
// Issue #691 moved both, by giving the verifier the reviewers' severity scale.
describe("a verification no probe evidence reaches", () => {
	it("keeps, less the build, the key and the verifier's version main gave it", () => {
		const { dismissed: _dismissed, dismissals: _dismissals, ...undismissed } = candidate;
		expect(verifierVersion).toBe("b0f54e570c78276d");
		const { code, packages, identified, ...rest } = verificationRequest({ ...sample, candidates: [undismissed] })
			.request as { [key: string]: RecordJson };
		expect({ code, packages, identified }).toEqual({
			code: codeVersion("verifier"),
			packages: melianInstall().digest,
			identified: melianInstall().identified,
		});
		expect(KeyedRequest.of("verification", rest).key).toBe(
			"bedddbb4b793424b6b08dd397cb8eb01f6a7a0db9e75a93757742f91c0bc3074",
		);
	});
});

describe("verificationRequest's probe evidence", () => {
	// Pull request #436, on merging the probing level: the verifier is shown a block of evidence per probing claim, and its
	// headings and wording reached no key, so a changed wording reused a verification judged under the old one.
	it("keys the probe evidence's wording and the blocks it renders", () => {
		const keyed = JSON.stringify(verificationRequest(sample).request);
		for (const wording of Object.values(evidenceWordingOf("trust-boundary")))
			expect(keyed).toContain(JSON.stringify(wording).slice(1, -1));
		const { text } = verificationRequest(sample).request as { text: { prompt: string } };
		const rests = (label: string, outcome: string, rerun: string) =>
			`## Claim ${label}'s probe\n\nClaim ${label} rests on probe <probe>, which the lens's prober wrote for attack 1 of the plan below. It ${outcome} when the prober ran it. ${rerun}`;
		expect(text.prompt).toContain(rests("c1", "failed, exiting 1", "Melian did not run it again."));
		expect(text.prompt).toContain(
			rests("c2", "failed, exiting 1", "Melian could not run it again; why is in the probe's block below."),
		);
		expect(text.prompt).toContain(rests("c3", "passed, exiting 0", "When Melian ran it again it failed, exiting 1."));
	});
});

const claimProbe: ClaimProbe = {
	id: "p1",
	attack: 1,
	plan: [{ target: "t", reason: "r", passing: "p", failing: "f" }],
	probe: {
		attack: 1,
		script: "process.exit(1)",
		files: [],
		result: { exitCode: 1, signal: null, output: "", truncated: false, timedOut: false },
		milliseconds: 1,
	},
	environment: {
		writer: { trusted: true, by: "reviewer" },
		trustWriters: true,
		read: [],
		host: { platform: "linux", sandbox: "bubblewrap", sandboxVersion: "0.0.81", arch: "x64", node: "24.0.0" },
	},
};

// A candidate whose first claim, from `lens`, rests on a probe, beside a correctness claim that does not.
function probed(lens: string): VerificationInput {
	const [claim] = candidate.state.claims;
	const own = { ...claim!, id: "1111111111111111", source: { check: `lens.${lens}`, version: "1@deep" } };
	return {
		...sample,
		candidates: [
			{
				...candidate,
				state: { ...candidate.state, claims: [own, claim!] },
				probes: { [probeClaimKey(own)]: claimProbe },
			},
		],
	};
}

// Each lens that probes words how its verifier judges a probe, so a verification whose claims rest on probes keys the
// judgement of each claim's own lens, and one whose claims do not keys none.
describe("a verification of claims that rest on probes", () => {
	const words = lensProbingWording as Map<string, LensProbingWording>;
	const judgedBy = (lens: string) => lensProbingWording.get(lens)!.judge;

	it("keys the judgement of each probed claim's lens, and of no lens whose claims carry no probe", () => {
		expect(verificationRequest(probed("tests")).request).toHaveProperty("judges", { tests: judgedBy("tests") });
		expect(verificationRequest(probed("trust-boundary")).request).toHaveProperty("judges", {
			"trust-boundary": judgedBy("trust-boundary"),
		});
		expect(verificationRequest(sample).request).not.toHaveProperty("judges");
		const both = probed("tests");
		const [first] = both.candidates;
		const second = probed("correctness").candidates[0]!;
		const keyed = verificationRequest({ ...both, candidates: [first!, { ...second, key: "second" }] });
		expect(keyed.request).toHaveProperty("judges", {
			correctness: judgedBy("correctness"),
			tests: judgedBy("tests"),
		});
	});

	it("changes the key when the probed claim's lens changes its judgement, and no other lens's key", () => {
		const tests = verificationRequest(probed("tests")).key;
		const trustBoundary = verificationRequest(probed("trust-boundary")).key;
		const plain = verificationRequest(sample).key;
		const own = words.get("tests")!;
		words.set("tests", { ...own, judge: `${own.judge} Judge it again.` });
		try {
			expect(verificationRequest(probed("tests")).key).not.toBe(tests);
			expect(verificationRequest(probed("trust-boundary")).key).toBe(trustBoundary);
			expect(verificationRequest(sample).key).toBe(plain);
		} finally {
			words.set("tests", own);
		}
		expect(verificationRequest(probed("tests")).key).toBe(tests);
	});

	// Codex's review of pull request #532: a probe that exits 125 says it could not test its attack, and the verifier
	// read it as "failed, exiting 125", a failure that confirms the claim. The request keys the wording it is shown.
	it("keys the wording that shows the verifier a probe that exited 125 could not test the attack", () => {
		const keyed = JSON.stringify(verificationRequest(probed("trust-boundary")).request);
		expect(keyed).toContain("exited 125 to say it could not test its attack, which shows nothing");
	});

	it("refuses to key a probed claim of a lens with no probing wording of its own", () => {
		expect(() => verificationRequest(probed("security"))).toThrow(
			"the security lens has no probing wording of its own, so it cannot probe",
		);
	});
});

describe("candidateKey", () => {
	it("keys every field of a candidate but its shown dismissals, its verdicts and its speaker's body", () => {
		const excluded = ["dismissals", "state.claims.0.verification", "state.speaker.message"];
		const keyed = (c: VerificationCandidate) => KeyedRequest.of("verification.candidate", { key: candidateKey(c) });
		expect(keyCoverage(keyed, candidate, { vary, excluded })).toEqual([]);
	});

	it("keys a verifier route by its order, so a reordered route reuses no verification", () => {
		const judge = { provider: "anthropic", modelId: "opus" };
		const backup = { provider: "openai", modelId: "terra" };
		expect(candidateKey({ ...candidate, route: [judge, backup] })).not.toBe(
			candidateKey({ ...candidate, route: [backup, judge] }),
		);
	});
});
