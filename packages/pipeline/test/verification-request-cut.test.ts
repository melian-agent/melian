import { KeyedRequest, type RecordJson } from "@melian-agent/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Proof } from "../src/carried.ts";
import { codeVersion, melianInstall } from "../src/code-version.ts";
import type * as Probing from "../src/probing.ts";
import {
	evidenceWordingOf,
	probeClaimKey,
	probeEvidenceBudget,
	probeEvidenceCutWording,
	renderProbeEvidence,
	renderProof,
	rerunEvidenceBudget,
	rerunKey,
} from "../src/probing.ts";
import { verificationRequest } from "../src/verification.ts";
import { claimKey } from "../src/verification-waves.ts";
import { cutCandidate, cutRequest, cutReruns } from "./fixtures/verification-cut.ts";

// Stands in for a change to how evidence is cut: a budget no cut fits, or a cut marker worded another way, which only a
// rendering that cut a part holds.
const change = vi.hoisted(() => ({ budget: undefined as number | undefined, reword: false }));
vi.mock("../src/probing.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof Probing>();
	return {
		...actual,
		boundProbeEvidence: (...[evidence, nonce, budget]: Parameters<typeof actual.boundProbeEvidence>) => {
			const shown = actual.boundProbeEvidence(evidence, nonce, change.budget ?? budget);
			return change.reword ? shown?.map((block) => block.replaceAll("[Melian cut ", "[Melian removed ")) : shown;
		},
	};
});

afterEach(() => {
	change.budget = undefined;
	change.reword = false;
});

const plain = cutCandidate("lens.correctness@1@careful", "0123456789abcdef", undefined);
const fitting = cutCandidate("lens.trust-boundary@1@deep", "1123456789abcdef", "S");
const cut = cutCandidate("lens.trust-boundary@1@careful", "2123456789abcdef", "s".repeat(probeEvidenceBudget + 1));
const keyOf = (...candidates: ReturnType<typeof cutCandidate>[]) =>
	verificationRequest(cutRequest(candidates), cutReruns(candidates));
// The key a request has without the build that judges it, which issue #437 added to every verification key.
const builtBy = {
	code: codeVersion("verifier"),
	packages: melianInstall().digest,
	identified: melianInstall().identified,
};
const keyWithoutBuild = (...candidates: ReturnType<typeof cutCandidate>[]) => {
	const { code, packages, identified, ...rest } = keyOf(...candidates).request as { [key: string]: RecordJson };
	expect({ code, packages, identified }).toEqual(builtBy);
	return KeyedRequest.of("verification", rest).key;
};

describe("verificationRequest's cut of probe evidence", () => {
	// Issue #357: keys main computed at 10cc833a, before cuts, for these requests, moved once by issue #488's fresh
	// failover wording. Issue #493 then changed the shared evidence wording on purpose, for a probe that ended with no
	// record of how and one that exited 125, so a verification stored before it is asked once more. Issue #437 moved each
	// once more by adding the build, issue #655 by changing the verifier's instructions, issue #688 by letting the
	// verifier state "none", and issue #674 by offering the read tools a dependency argument. Issue #635 moved each by the bound on a verdict's text, and
	// issue #895 by asking about a finding again after its code changed. Less the build, each keys as the merge does.
	it("keys a request with no probe evidence as main did before cuts, and one whose evidence fits with the sandbox release its probe environment names", () => {
		expect(keyWithoutBuild(plain)).toBe("896fc488482424805103069f4671a6feab7c531aec6761c8104f5390c85612dc");
		expect(keyWithoutBuild(fitting)).toBe("16818817cc5bb3a16ae845867a347fe7682709500f560d2174ee53bc241bf8d1");
		expect(keyWithoutBuild(plain, fitting)).toBe("bc3244f02871928725c471eaa1d00b419c7abe310b1835bc4e08f1f4848477a9");
		expect(keyOf(plain, fitting).request).not.toHaveProperty("cuts");
	});

	it("keys the evidence a cut candidate's verifier is shown, and no cut for a candidate whose evidence fits", () => {
		const { cuts } = keyOf(plain, cut, fitting).request as { cuts: Record<string, string> };
		expect(Object.keys(cuts)).toEqual([cut.key]);
		expect(cuts[cut.key]).toContain("## Claim c1's probe");
		expect(cuts[cut.key]).toContain(probeEvidenceCutWording.conclude);
		expect(cuts[cut.key]).toMatch(/\n\[Melian cut \d+ bytes here\]\n/);
		expect(Buffer.byteLength(cuts[cut.key]!)).toBeLessThanOrEqual(probeEvidenceBudget);
		// The key's fixed nonce stands in for the review's, which is drawn afresh on every review.
		expect(cuts[cut.key]).not.toContain("n".repeat(24));
	});

	it("cuts a candidate's own probes to what the probes of its earlier reports leave of one budget", () => {
		const nonce = "n".repeat(24);
		const proof = (script: string) => ({
			report: { record: "1", finding: "2" },
			rerun: {
				probes: [
					{
						attack: { target: "t", reason: "r", passing: "p", failing: "f" },
						script,
						files: [],
						exit: 1,
						passes: 0,
					},
				],
			},
			regions: [],
			cited: [],
		});
		const own = cutCandidate("lens.trust-boundary@1@careful", "4123456789abcdef", "s".repeat(40 * 1024));
		const carrying = (...proofs: Proof[]) => ({
			...own,
			carried: {
				[claimKey(own.state.claims[0]!)]: {
					alone: true,
					ruleId: "trust-boundary",
					severity: "P1" as const,
					sightings: [],
					texts: [],
					answers: [],
					proofs,
				},
			},
		});
		const cutsOf = (candidate: ReturnType<typeof cutCandidate>) =>
			(keyOf(candidate).request as { cuts?: Record<string, string> }).cuts?.[own.key];
		expect(cutsOf(own)).toBeUndefined();
		const proofs = [proof("p".repeat(rerunEvidenceBudget / 2)), proof("q".repeat(rerunEvidenceBudget / 2 - 8192))];
		const shown = proofs.map((each) => renderProof("c1", each, nonce)).join("\n\n");
		const left = probeEvidenceBudget - Buffer.byteLength(shown);
		expect(Buffer.byteLength(cutsOf(carrying(...proofs))!)).toBeLessThanOrEqual(left);
		expect(Buffer.byteLength(cutsOf(carrying(...proofs))!)).toBeGreaterThan(left - 1024);
		// Evidence of exactly what is left is whole, and one byte more is cut.
		const sized = (bytes: number) => {
			const each = cutCandidate(own.key, "4123456789abcdef", "s".repeat(bytes));
			const [claim] = each.state.claims;
			const { [probeClaimKey(claim!)]: probe } = each.probes!;
			const again = cutReruns([each])[rerunKey(claim!, probe!)];
			const whole = renderProbeEvidence(evidenceWordingOf("trust-boundary"), "c1", probe!, again, nonce);
			return { bytes: Buffer.byteLength(whole), candidate: { ...each, carried: carrying(...proofs).carried } };
		};
		const room = left - sized(0).bytes;
		expect(sized(room).bytes).toBe(left);
		expect(cutsOf(sized(room).candidate)).toBeUndefined();
		expect(cutsOf(sized(room + 1).candidate)).toBeDefined();
		// A report with no probe to show takes its few words of it, and enough of them leave no room to ask anything.
		const none = { ...proof(""), rerun: { none: "kept" } as const };
		const words = Buffer.byteLength(`${renderProof("c1", none, nonce)}\n\n`);
		const most = Math.floor((probeEvidenceBudget + 2) / words);
		const asking = (count: number) => {
			const { probes: _, ...bare } = carrying(...Array(count).fill(none));
			return cutsOf(bare);
		};
		expect(asking(most)).toBeUndefined();
		expect(asking(most + 1)).toMatch(/^Melian did not ask the verifier: .* 1 probing claim passes/);
		// A claim of its own that no earlier round reported is not one of them.
		const [other] = plain.state.claims;
		const beside = carrying(...Array(most + 1).fill(none));
		const two = { ...beside, state: { ...beside.state, claims: [...beside.state.claims, other!] } };
		expect(cutsOf({ ...two, probes: {} })).toMatch(/ 1 probing claim passes/);
	});

	// Round 2's design finding on this pull request: a key that held a cut over fixed samples missed a change the samples
	// did not exercise. The key now holds the cut each candidate is shown, so any change that reaches a prompt reaches it.
	it("changes the key of a request whose candidate's cut renders differently, and of no request without one", () => {
		const before = [keyOf(cut), keyOf(cut, fitting), keyOf(fitting), keyOf(plain)].map(({ key }) => key);
		change.reword = true;
		const after = [keyOf(cut), keyOf(cut, fitting), keyOf(fitting), keyOf(plain)].map(({ key }) => key);
		expect(after[0]).not.toBe(before[0]);
		expect(after[1]).not.toBe(before[1]);
		expect(after.slice(2)).toEqual(before.slice(2));
	});

	// Codex's third review on this pull request: evidence holding the key's fixed nonce, here a script of zeroes, renders
	// shorter under it than under the review's own nonce, so the key saw no cut where the verifier was shown one.
	it("keys the cut the verifier is shown under the review's nonce, whatever the head's text holds", () => {
		const zeroes = cutCandidate(
			"lens.trust-boundary@1@deep",
			"3123456789abcdef",
			"0".repeat(probeEvidenceBudget - 100),
		);
		const under = (nonce: string) => {
			const request = cutRequest([zeroes]);
			return verificationRequest({ ...request, revision: { ...request.revision, nonce } }, cutReruns([zeroes]));
		};
		const { cuts } = under("n".repeat(24)).request as { cuts?: Record<string, string> };
		expect(cuts?.[zeroes.key]).toMatch(/\n\[Melian cut \d+ bytes here\]\n/);
		expect(cuts?.[zeroes.key]).not.toContain("n".repeat(24));
		expect(under("m".repeat(24)).key).toBe(under("n".repeat(24)).key);
	});

	it("keys a candidate no cut fits by why it is asked nothing, the same under every cut that refuses it", () => {
		const shown = keyOf(cut).key;
		change.budget = 1;
		const refused = keyOf(cut);
		expect((refused.request as { cuts: Record<string, string> }).cuts).toEqual({
			[cut.key]: expect.stringMatching(
				new RegExp(`^Melian did not ask the verifier: .* 1 probing claim passes the ${probeEvidenceBudget} bytes`),
			),
		});
		expect(refused.key).not.toBe(shown);
		expect(keyOf(cut).key).toBe(refused.key);
		change.budget = 2;
		expect(keyOf(cut).key).toBe(refused.key);
	});
});
