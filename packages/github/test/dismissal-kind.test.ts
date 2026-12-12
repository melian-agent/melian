import {
	Adjudication,
	defaultConfig,
	Finding,
	type FindingInput,
	type LedgerRound,
	type Verdict,
} from "@melian-agent/core";
import { Ledger, renderResolvedReply, renderReviewBody } from "@melian-agent/github";
import { describe, expect, it } from "vitest";

// A dismissal's kind says why it stands, so every place GitHub shows a dismissal says it, with the mitigating files.
const base = "c".repeat(40);
const head = "a".repeat(40);
const secret = "11".repeat(32);
const links = { web: "https://github.com/melian-agent/example" };

const input: FindingInput = {
	rule: "null-dereference",
	message: "The manager may be absent.",
	file: "src/user.ts",
	startLine: 3,
	snippet: "user.manager.name",
	occurrence: 0,
	cause: "introduced",
	severity: "P2",
	resolution: "acknowledge",
	explanation: { what: "The manager may be absent.", whyHere: "The change drops the check.", whatToDo: "Check it." },
	source: { check: "lens.correctness", version: "1" },
};
const created = Finding.create({ ...input, status: "dismissed" });
const finding = Finding.from({
	...created.toJSON(),
	properties: {
		...created.properties,
		dismissal: {
			by: "Tal <tal@melian.invalid>",
			reason: "The loader checks it.",
			at: "2026-11-01T00:00:00Z",
			kind: "mitigated-elsewhere",
			mitigatedBy: ["lib/check.ts", "lib/guard.ts"],
		},
	},
});
const verdict: Verdict = new Adjudication({
	findings: [finding],
	manifest: [],
	checks: [],
	config: defaultConfig,
}).adjudicate();
const plan = verdict.publication(
	{
		[finding.id]: {
			ruleId: "null-dereference",
			path: "src/user.ts",
			line: 3,
			revision: "e".repeat(40),
			thread: "100",
		},
	},
	{},
	head,
);
const closed = plan.resolved.find((each) => each.id === finding.id)!;
const said = ", mitigated elsewhere in `lib/check.ts` and `lib/guard.ts`: The loader checks it.";

describe("a dismissal with a kind, on GitHub", () => {
	it("says its kind and mitigating files in the reply in its thread", () => {
		expect(renderResolvedReply(closed, head, secret).split("\n").at(-1)).toBe(
			`Dismissed at \`${head.slice(0, 12)}\`${said}`,
		);
	});

	it("says them in the review body's fold and in its list of findings dismissed since the last review", () => {
		const body = renderReviewBody(
			{
				pullRequest: 7,
				revision: head,
				base,
				fingerprint: verdict.fingerprint(),
				round: 1,
				verdict,
				findings: [],
				stillOpen: 0,
				resolved: [closed].map(({ thread: _, ...rest }) => rest),
				secret,
			},
			links,
		);
		expect(body).toContain(`- \`${finding.id}\` \`null-dereference\` in \`src/user.ts\`${said}\n`);
		expect(body).toContain(`- \`null-dereference\` in \`src/user.ts\` line 3${said}`);
	});

	it("says them in the ledger's dismissals", () => {
		const text = Ledger.from(
			verdict,
			{ rounds: [{ base, head, round: 1, verdict: verdict.toJSON(), resolved: [] } satisfies LedgerRound] },
			{ pullRequest: 7, secret, walkthrough: { enabled: false, collapsed: true, diagrams: false } },
		).render(links);
		expect(text).toContain(`- ${finding.id} \`null-dereference\`${said}`);
	});
});

describe("a mitigating file whose name holds a bidirectional override, on GitHub", () => {
	// Built at run time, since a formatting pass would write the character itself into the source.
	const override = String.fromCharCode(0x202e);
	const mitigated = Finding.from({
		...finding.toJSON(),
		properties: {
			...finding.properties,
			dismissal: { ...finding.properties.dismissal!, mitigatedBy: [`lib/guard${override}.ts`] },
		},
	});
	const verdictOf = new Adjudication({
		findings: [mitigated],
		manifest: [],
		checks: [],
		config: defaultConfig,
	}).adjudicate();
	const posted = verdictOf.publication(
		{
			[mitigated.id]: {
				ruleId: "null-dereference",
				path: "src/user.ts",
				line: 3,
				revision: "e".repeat(40),
				thread: "100",
			},
		},
		{},
		head,
	);
	const reply = posted.resolved.find((each) => each.id === mitigated.id)!;
	const shown = ", mitigated elsewhere in `lib/guard\\u202e.ts`: The loader checks it.";

	it("shows the override as an escape wherever a dismissal is said, never as the character", () => {
		const body = renderReviewBody(
			{
				pullRequest: 7,
				revision: head,
				base,
				fingerprint: verdictOf.fingerprint(),
				round: 1,
				verdict: verdictOf,
				findings: [],
				stillOpen: 0,
				resolved: [reply].map(({ thread: _, ...rest }) => rest),
				secret,
			},
			links,
		);
		const ledger = Ledger.from(
			verdictOf,
			{ rounds: [{ base, head, round: 1, verdict: verdictOf.toJSON(), resolved: [] } satisfies LedgerRound] },
			{ pullRequest: 7, secret, walkthrough: { enabled: false, collapsed: true, diagrams: false } },
		).render(links);
		expect(renderResolvedReply(reply, head, secret).split("\n").at(-1)).toBe(
			`Dismissed at \`${head.slice(0, 12)}\`${shown}`,
		);
		expect(body).toContain(`- \`${mitigated.id}\` \`null-dereference\` in \`src/user.ts\`${shown}\n`);
		expect(ledger).toContain(`- ${mitigated.id} \`null-dereference\`${shown}`);
		expect([body, ledger].some((text) => text.includes(override))).toBe(false);
	});
});
