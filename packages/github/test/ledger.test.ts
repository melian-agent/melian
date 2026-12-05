import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	Adjudication,
	defaultConfig,
	Finding,
	type LedgerRound,
	Revision,
	replyKey,
	type StoredRunDetails,
	Verdict,
} from "@melian-agent/core";
import { createGitHubProvider, Ledger, marker, maxBodyLength, parseMarker, verifyMarker } from "@melian-agent/github";
import {
	backgroundContext as context,
	createMemoryStorage,
	defineDoc,
	type Harness,
	openSqliteStorage,
	publishReview,
	summarizeReview,
} from "@melian-agent/pipeline";
import { fauxAssistantMessage, fauxToolCall, scriptConversations, textOf } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VerdictDocument } from "../../pipeline/src/adjudication.ts";
import { LedgerDocument, PublishedDocument, PublisherDocument } from "../../pipeline/src/publish.ts";
import { inline, renderResolvedReply } from "../src/publication.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";
import {
	emptyName,
	isolatedGitEnv,
	lensScript,
	moveTo,
	openPublishHarness,
	pullRequestState,
	pushRevisionThree,
	pushRevisionTwo,
	reviewScenario,
	scenarioModels,
	scenarioRepository,
	stackOnParent,
	unsafeManager,
} from "./fixtures/scenario.ts";

const base = "a".repeat(40);
const head = "b".repeat(40);
const secret = "11".repeat(32);
const links = { web: "https://github.com/melian-agent/example" };
const finding = Finding.create({
	rule: "unsafe",
	message: "Unsafe input",
	file: "src/run.ts",
	startLine: 7,
	snippet: "run(input)",
	occurrence: 0,
	severity: "P1",
	cause: "introduced",
	resolution: "block",
	source: { check: "lens.security", version: "1" },
	explanation: { what: "Unsafe input", whyHere: "New input", whatToDo: "Validate it" },
});
const verdict = new Adjudication({ findings: [finding], manifest: [], checks: [], config: defaultConfig }).adjudicate();
const round: LedgerRound = {
	base,
	head,
	round: 1,
	verdict: verdict.toJSON(),
	resolved: [],
	walkthrough: { summary: "A change to input", files: [{ path: "src/run.ts", summary: "Reads input" }] },
};
const options = { pullRequest: 7, secret, walkthrough: { enabled: true, collapsed: true, diagrams: true } };

describe("ledger rendering", () => {
	it("lists the full line range for a multi-line finding", () => {
		const span = Finding.create({
			rule: "unsafe",
			message: "Unsafe input",
			file: "src/run.ts",
			startLine: 7,
			endLine: 9,
			snippet: "run(\n  input\n)",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			source: { check: "static.example" },
			explanation: finding.properties.explanation,
		});
		const decided = new Adjudication({
			findings: [span],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const body = Ledger.from(decided, { rounds: [{ ...round, verdict: decided.toJSON() }] }, options).render(links);
		expect(body).toContain(`- ${span.id}: \`src/run.ts\`:7-9 — \`unsafe\` (block): Unsafe input\n`);
	});

	it.each([undefined, "Input checked upstream."])(
		"lists legacy merged dismissal members from a stored verdict: %s",
		(reason) => {
			const dismissed = Finding.from({
				...finding.toJSON(),
				properties: {
					...finding.properties,
					status: "dismissed",
					...(reason === undefined ? {} : { dismissal: { by: "Private author", at: "2026-10-17", reason } }),
					alsoReportedAs: [{ ...finding.report(), id: "legacy-member", ruleId: "legacy-rule" }],
				},
			});
			const stored = {
				...verdict.toJSON(),
				findings: { block: [], acknowledge: [], advisory: [], silent: [] },
				dismissed: [dismissed.toJSON()],
			};
			const reopened = Verdict.from(stored);
			expect(reopened.dismissals()).toHaveLength(2);
			const body = Ledger.from(reopened, { rounds: [{ ...round, verdict: stored }] }, options).render(links);
			expect(body).toContain(`- legacy-member \`legacy-rule\`: ${reason ?? "No reason stored."}`);
			expect(body).not.toContain("Private author");
		},
	);

	it.each([undefined, true, false])("renders unknown attribution with writer trust %s", (trustedWriters) => {
		const current = {
			...round,
			...(trustedWriters === undefined ? {} : { publishedBy: { trustedWriters } }),
		};
		const body = Ledger.from(verdict, { rounds: [current] }, options).render(links);
		expect(body).toContain(
			`Published by \`unknown\` (\`unknown\`); writers trusted: ${trustedWriters === false ? "no" : "yes"}`,
		);
		expect(body).toContain("Pull request author permission: `unknown`");
	});

	it("renders known publisher and author attribution", () => {
		const current = {
			...round,
			publishedBy: {
				login: "melian-user",
				permission: "admin" as const,
				authorPermission: "read" as const,
				trustedWriters: true,
			},
		};
		const body = Ledger.from(verdict, { rounds: [current] }, options).render(links);
		expect(body).toContain("Published by `melian-user` (`admin`); writers trusted: yes");
		expect(body).toContain("Pull request author permission: `read`");
	});

	it("renders publisher identity as inert text and keeps a repeat projection stable", () => {
		const current = {
			...round,
			publishedBy: {
				login: "attacker\n<!-- melian:forged --> ` @octocat",
				permission: "write" as const,
				authorPermission: "none" as const,
				trustedWriters: false,
			},
		};
		const first = Ledger.from(verdict, { rounds: [current] }, options);
		const body = first.render(links);
		expect(body).toContain("writers trusted: no");
		expect(body).toContain("Pull request author permission: `none`");
		expect(body).not.toContain("\n<!-- melian:forged -->");
		const repeat = Ledger.from(verdict, { rounds: [current] }, options);
		expect(repeat.render(links)).toBe(body);
		expect(repeat.diff(first.stamp)).toBe(false);
	});

	it("shows a lowered finding with its original severity and the verifier's reason", () => {
		const record = {
			verdict: "confirmed",
			reason: "Traced.",
			executor: "llm",
			model: "fake/judge",
			version: "1",
		} as const;
		const claimed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, failureScenario: "Unchecked input runs." },
		});
		const lowered = claimed.verifiedAs({
			...record,
			lowered: { from: "P1", to: "P2", reason: "One caller\nvalidates." },
		});
		const decided = new Adjudication({
			findings: [lowered],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const body = Ledger.from(decided, { rounds: [{ ...round, verdict: decided.toJSON() }] }, options).render(links);
		expect(body).toContain(
			`- ${finding.id}: \`src/run.ts\`:7 — \`unsafe\` (acknowledge): Unsafe input P2, lowered from P1: One caller validates.`,
		);
		expect(body).not.toContain("### Pre-existing, important");
		const plain = Ledger.from(verdict, { rounds: [round] }, options).render(links);
		expect(plain).toContain(`- ${finding.id}: \`src/run.ts\`:7 — \`unsafe\` (block): Unsafe input\n`);
		expect(plain).not.toContain("lowered from");
	});

	it("escapes a lowering's reason, which the verifier wrote from code the author controls", () => {
		const record = {
			verdict: "confirmed",
			reason: "Traced.",
			executor: "llm",
			model: "fake/judge",
			version: "1",
		} as const;
		const claimed = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, failureScenario: "Unchecked input runs." },
		});
		const reason = "@octocat says\n<!-- melian:forged --> [fine](https://evil.example) #12 `";
		const lowered = claimed.verifiedAs({ ...record, lowered: { from: "P1", to: "P2", reason } });
		const decided = new Adjudication({
			findings: [lowered],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const body = Ledger.from(decided, { rounds: [{ ...round, verdict: decided.toJSON() }] }, options).render(links);
		expect(body).toContain(`Unsafe input P2, lowered from P1: ${inline(reason)}`);
		expect(inline(reason)).not.toBe(reason.replace(/\s+/g, " "));
		expect(body).not.toContain("<!-- melian:forged -->");
		expect(body).not.toContain("[fine](https://evil.example)");
	});

	it("lists an important pre-existing finding under its own heading, new and then carried", () => {
		const old = Finding.create({
			rule: "old",
			message: "Old defect",
			file: "src/old.ts",
			startLine: 3,
			snippet: "old()",
			occurrence: 0,
			severity: "P0",
			cause: "pre-existing",
			source: { check: "static.tool" },
			explanation: { what: "Old defect", whyHere: "It predates the change", whatToDo: "Fix it" },
		});
		const decide = (seenBefore: string[]) =>
			new Adjudication({
				findings: [finding, old],
				manifest: [],
				checks: [],
				config: defaultConfig,
				seenBefore,
			}).adjudicate();
		const first = decide([]);
		const body = Ledger.from(first, { rounds: [{ ...round, verdict: first.toJSON() }] }, options).render(links);
		expect(body).toContain(
			[
				`- ${finding.id}: \`src/run.ts\`:7 — \`unsafe\` (block): Unsafe input`,
				"### Pre-existing, important",
				`- ${old.id} (new, originally P0): \`src/old.ts\`:3 — \`old\` (advisory): Old defect`,
			].join("\n\n"),
		);
		expect(body).not.toContain(`- ${old.id}: `);
		const second = decide([old.id]);
		const later = Ledger.from(second, { rounds: [{ ...round, verdict: second.toJSON() }] }, options).render(links);
		expect(later).toContain(`- ${old.id} (carried, originally P0): `);
	});

	it("leaves a member that only its floor lifts out of the summary and the stamp's open count", () => {
		const quiet = { ...defaultConfig, resolution: { ...defaultConfig.resolution, P0: "silent" as const } };
		const old = Finding.create({
			rule: "old",
			message: "Old defect",
			file: "src/old.ts",
			startLine: 3,
			snippet: "old()",
			occurrence: 0,
			severity: "P0",
			cause: "pre-existing",
			source: { check: "static.tool" },
			explanation: { what: "Old defect", whyHere: "It predates the change", whatToDo: "Fix it" },
		});
		const lifted = new Adjudication({ findings: [old], manifest: [], checks: [], config: quiet }).adjudicate();
		const ledger = Ledger.from(lifted, { rounds: [{ ...round, verdict: lifted.toJSON() }] }, options);
		const body = ledger.render(links);
		expect(ledger.stamp.counts).toEqual({ open: 0, blocking: 0, dismissed: 0 });
		expect(body).toContain("**passed**.\n\nNo findings need attention.");
		expect(body).toContain(
			`### Pre-existing, important\n\n- ${old.id} (new, originally P0): \`src/old.ts\`:3 — \`old\` (advisory): Old defect`,
		);
		const counted = new Adjudication({
			findings: [old],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const plain = Ledger.from(counted, { rounds: [{ ...round, verdict: counted.toJSON() }] }, options);
		expect(plain.stamp.counts.open).toBe(1);
		expect(plain.render(links)).toContain("No blocking findings, 1 advisory.");
		expect(plain.render(links)).toContain(" | Advisory | ");
		expect(plain.render(links)).not.toMatch(/\p{Emoji_Presentation}|\u{FE0F}/u);
	});

	it("names the heading in a member's inline comment when the provider posts it", async () => {
		const old = Finding.create({
			rule: "old",
			message: "Old defect",
			file: "src/old.ts",
			startLine: 3,
			snippet: "old()",
			occurrence: 0,
			severity: "P0",
			cause: "pre-existing",
			source: { check: "static.tool" },
			explanation: { what: "Old defect", whyHere: "It predates the change", whatToDo: "Fix it" },
		});
		const decided = new Adjudication({
			findings: [finding, old],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const state = pullRequestState();
		state.pull.base.sha = base;
		state.pull.head.sha = head;
		state.lines = { "src/old.ts": [[1, 5]], "src/run.ts": [[1, 9]] };
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		await provider.postReview({
			pullRequest: 7,
			revision: head,
			base,
			fingerprint: decided.fingerprint(),
			round: 1,
			verdict: decided,
			findings: [
				{ finding: old, placement: { kind: "lines", startLine: 3, line: 3 } },
				{ finding, placement: { kind: "lines", startLine: 7, line: 7 } },
			],
			stillOpen: 0,
			resolved: [],
			secret,
		});
		const bodies = Object.fromEntries(state.comments.map((comment) => [comment.path, comment.body]));
		expect(bodies["src/old.ts"]).toContain("**Pre-existing, important**, new on this revision.");
		expect(bodies["src/run.ts"]).not.toContain("Pre-existing, important");
	});

	it("renders run details beside verification outcomes, including refuted claims", () => {
		const judged = Finding.from({
			...finding.toJSON(),
			properties: {
				...finding.properties,
				failureScenario: "Passing unchecked input runs it.",
				evidence: [{ file: "src/run.ts", startLine: 7, role: "context", revision: "head", snippet: "run(input)" }],
				verification: {
					verdict: "confirmed",
					reason: "Traced the failure.",
					executor: "llm",
					model: "fake/judge",
					version: "1",
				},
			},
		});
		const refuted = Finding.from({
			...judged.toJSON(),
			properties: {
				...judged.properties,
				id: "refuted-finding",
				verification: { ...judged.properties.verification!, verdict: "refuted" },
			},
		});
		const current = new Adjudication({
			findings: [judged, refuted],
			manifest: ["verifier"],
			checks: [{ name: "verifier", status: "ran" }],
			config: defaultConfig,
		}).adjudicate();
		const posted: LedgerRound = {
			...round,
			verdict: current.toJSON(),
			details: {
				policy: "config",
				manifest: ["lens.security", "verifier"],
				standards: ["AGENTS.md"],
				lenses: [
					{
						name: "security",
						version: "1",
						level: "careful",
						models: ["fake/finder"],
						ran: "fake/finder",
						budget: { findings: 8 },
					},
				],
			},
		};
		const body = Ledger.from(current, { rounds: [posted] }, options).render(links);
		expect(body).toContain("1 confirmed, 0 plausible, 1 refuted, 0 unverified");
		expect(body).toContain("1 refuted finding not posted");
		expect(body).toContain("<summary>Run details</summary>");
		expect(body).toContain("security@1, careful; route fake/finder; ran on fake/finder");
		expect(body).toContain("Manifest: lens.security, verifier");
	});

	it("stamps the open, blocking and dismissed counts", () => {
		const warning = Finding.from({
			...finding.toJSON(),
			properties: { ...finding.properties, id: "warning-finding", severity: "P3", resolution: "advisory" },
		});
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: {
				...finding.properties,
				id: "dismissed-finding",
				status: "dismissed",
				dismissal: { by: "Reviewer", reason: "Input is validated upstream.", at: "2026-10-05" },
			},
		});
		const counted = new Adjudication({
			findings: [finding, warning, dismissed],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const { stamp } = Ledger.from(counted, { rounds: [{ ...round, verdict: counted.toJSON() }] }, options);
		expect(stamp.counts).toEqual({ open: 2, blocking: 1, dismissed: 1 });
	});

	it("reads back a signed stamp and rejects a changed stamp", () => {
		const ledger = Ledger.from(verdict, { rounds: [round] }, options);
		const body = ledger.render(links);
		const marker = parseMarker(body.split("\n")[0]!)!;
		expect(marker.kind).toBe("ledger");
		expect(verifyMarker(marker, secret)).toBe(true);
		expect(Ledger.readStamp(body)).toEqual(ledger.stamp);
		expect(ledger.diff(Ledger.readStamp(body))).toBe(false);
		expect(Ledger.readStamp(body.replace('"round":1', '"round":2'))).toBeUndefined();
	});

	it("shows an earlier round whose findings were trimmed by its revision and status", () => {
		const trimmed = { base: "a".repeat(40), head: "c".repeat(40), round: 1, status: "findings" as const };
		const current = Ledger.from(verdict, { rounds: [trimmed, round] }, options);
		expect(current.render(links)).toContain(
			"<summary>Earlier round 1 at cccccccccccc</summary>\n\naaaaaaaaaaaa..cccccccccccc; findings.",
		);
	});

	it("switches the walkthrough and keeps earlier rounds collapsed with their heads", () => {
		const earlier = {
			...round,
			head: "c".repeat(40),
			resolved: [{ id: finding.id, ruleId: finding.ruleId, path: "src/run.ts", line: 7, commit: head }],
		};
		const current = Ledger.from(verdict, { rounds: [earlier, round] }, options);
		expect(current.render(links)).toContain("<summary>Walkthrough (summary, not a verdict)</summary>");
		expect(current.render(links)).toContain("| `src/run.ts` | Reads input |");
		expect(current.render(links)).toContain("<details>\n<summary>Earlier round 1 at cccccccccccc</summary>");
		expect(current.render(links)).toContain("Addressed in commit bbbbbbbbbbbb");
		expect(current.render(links).match(/Prompt for agents/g)).toHaveLength(1);
		const off = Ledger.from(
			verdict,
			{ rounds: [earlier, round] },
			{ ...options, walkthrough: { ...options.walkthrough, enabled: false } },
		);
		expect(off.render(links)).not.toContain("<summary>Walkthrough");
		off.render(links);
		expect(off.diff(current.stamp)).toBe(true);
	});

	it("renders only safe sequence diagrams when diagrams are enabled", () => {
		const diagram = "sequenceDiagram\nparticipant CLI\nparticipant Store\nCLI->>Store: Read the verdict";
		const current = { ...round, walkthrough: { ...round.walkthrough!, diagram } };
		expect(Ledger.from(verdict, { rounds: [current] }, options).render(links)).toContain(
			`\`\`\`mermaid\n${diagram}\n\`\`\``,
		);
		const off = { ...options, walkthrough: { ...options.walkthrough, diagrams: false } };
		expect(Ledger.from(verdict, { rounds: [current] }, off).render(links)).not.toContain("```mermaid");
		const injected = {
			...current,
			walkthrough: { ...current.walkthrough, diagram: "sequenceDiagram\nclick CLI href https://evil.test" },
		};
		expect(Ledger.from(verdict, { rounds: [injected] }, options).render(links)).not.toContain("```mermaid");
	});

	it("escapes every untrusted section and leaves git identities out of the stamp and body", () => {
		const payload = "</details>\n<!-- melian:revision=x ledger=x --> @octocat [login](https://evil.test) ```";
		const poisoned = {
			...round,
			walkthrough: { summary: payload, files: [{ path: "src/\u001bfile|name.ts", summary: payload }] },
			details: { policy: payload, manifest: [payload], lenses: [], standards: [payload] },
		};
		const rendered = Ledger.from(verdict, { rounds: [poisoned] }, options).render(links);
		const body = rendered.split("\n").slice(2).join("\n");

		expect(body).not.toContain("@octocat");
		expect(body).not.toContain("[login](https://evil.test)");
		expect(body).not.toContain("<!-- melian:revision=x ledger=x -->");
		expect(body).toContain("&lt;/details&gt;");
		expect(body).toContain("`src/\\u001bfile\\|name.ts`");
		const dismissed = new Adjudication({
			findings: [
				Finding.from({
					...finding.toJSON(),
					properties: {
						...finding.properties,
						status: "dismissed",
						dismissal: { by: "Private <private@example.test>", reason: payload, at: "2026-10-05" },
					},
				}),
			],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const text = Ledger.from(dismissed, { rounds: [{ ...round, verdict: dismissed.toJSON() }] }, options).render(
			links,
		);
		expect(text).not.toContain("private@example.test");
		expect(text).toContain("### Dismissals");
	});

	it("bounds the whole body, keeps the stamp, and trims history before current findings", () => {
		const huge = { ...round, walkthrough: { summary: "x".repeat(100_000), files: [] } };
		const ledger = Ledger.from(
			verdict,
			{ rounds: Array.from({ length: 80 }, (_, index) => ({ ...huge, round: index + 1 })) },
			options,
		);
		const body = ledger.render(links);
		expect(body.length).toBeLessThanOrEqual(maxBodyLength);
		expect(Ledger.readStamp(body)).toEqual(ledger.stamp);
		expect(body).toContain("This ledger was cut");
		expect(body).toContain("Unsafe input");
		expect(body.match(/<details>/g)?.length ?? 0).toBe(body.match(/<\/details>/g)?.length ?? 0);
	});
	it("leaves earlier rounds that are already one line alone and cuts the walkthrough instead", () => {
		const rounds = [
			{ round: 1, base, head: "c".repeat(40), status: verdict.status },
			{ round: 2, base, head: "d".repeat(40), status: verdict.status },
			{ ...round, round: 3, walkthrough: { summary: "w".repeat(3000), files: [] } },
		];
		const ledger = Ledger.from(verdict, { rounds }, options);
		const roomy = ledger.render(links);
		const body = ledger.render(links, roomy.length - 3300);
		expect(body.length).toBeLessThanOrEqual(roomy.length - 3300);
		expect(body).not.toContain("Details trimmed.");
		expect(body).not.toContain("w".repeat(3000));
		expect(body).toContain("This ledger was cut");
	});
	it("shortens a full earlier round and shrinks the body", () => {
		const rounds = [
			{ ...round, round: 1, walkthrough: { summary: "y".repeat(3000), files: [] } },
			{ ...round, round: 2 },
		];
		const ledger = Ledger.from(verdict, { rounds }, options);
		const roomy = ledger.render(links);
		const body = ledger.render(links, roomy.length - 1000);
		expect(body.length).toBeLessThan(roomy.length);
		expect(body).toMatch(/Earlier round 1 at[^\n]*<\/summary>\n\n[^\n]*Details trimmed\./);
	});
	it("drops the oldest earlier round first and keeps the current round", () => {
		const rounds = Array.from({ length: 6 }, (_, index) => ({
			...round,
			round: index + 1,
			walkthrough: { summary: (index === 5 ? "z" : "y").repeat(800), files: [] },
		}));
		const ledger = Ledger.from(verdict, { rounds }, options);
		const roomy = ledger.render(links);
		const size = roomy.length;
		const body = ledger.render(links, size - 1500);
		expect(body.length).toBeLessThanOrEqual(size - 1500);
		expect(body).toContain("Unsafe input");
		expect(Ledger.readStamp(body)).toEqual(ledger.stamp);
		expect(body).toContain("This ledger was cut");
		expect(body).toMatch(/Earlier round 1 at[^\n]*<\/summary>\n\n[^\n]*Details trimmed\./);
		expect(body).toContain("y".repeat(800));
		expect(body).toContain("z".repeat(800));
	});

	it("rejects visible tampering, truncation and a digest hidden in another marker field", () => {
		const ledger = Ledger.from(verdict, { rounds: [round] }, options);
		const body = ledger.render(links);
		expect(Ledger.readStamp(body.replace("Reads input", "Different text"))).toBeUndefined();
		expect(Ledger.readStamp(body.slice(0, -20))).toBeUndefined();
		const opening = parseMarker(body.split("\n")[0]!)!;
		const wrong = [marker(opening.revision, "ledger", "0123456789abcdef", secret), ...body.split("\n").slice(1)].join(
			"\n",
		);
		expect(parseMarker(wrong.split("\n")[0]!)).toMatchObject({ kind: "ledger", id: "0123456789abcdef" });
		expect(verifyMarker(parseMarker(wrong.split("\n")[0]!)!, secret)).toBe(true);
		expect(Ledger.readStamp(wrong)).toBeUndefined();
		expect(Ledger.readStamp(body)).toBeDefined();
	});

	it("renders no empty agent prompt or unrecorded verifier claim", () => {
		const passed = new Adjudication({ findings: [], manifest: [], checks: [], config: defaultConfig }).adjudicate();
		const body = Ledger.from(passed, { rounds: [{ ...round, verdict: passed.toJSON() }] }, options).render(links);
		expect(passed.agentPrompt("#7")).toBe("");
		expect(body).not.toContain("Prompt for agents");
		expect(body).not.toContain("the verifier has not run");
	});

	it("escapes separator characters in stamps and flattens multiline prose", () => {
		const current = {
			...round,
			details: {
				policy: "policy",
				manifest: [],
				lenses: [
					{ name: "lens\u2028name\u2029", version: "1", level: "careful", models: [], budget: { findings: 1 } },
				],
				standards: [],
			},
			walkthrough: { summary: "one\ntwo", files: [] },
		};
		const ledger = Ledger.from(verdict, { rounds: [current] }, options);
		const body = ledger.render(links);
		expect(body.split("\n")[1]).toContain("\\u2028");
		expect(body.split("\n")[1]).toContain("\\u2029");
		expect(Ledger.readStamp(body)).toEqual(ledger.stamp);
		expect(body).toContain("one two");
		expect(body).not.toContain("one\\u000atwo");
	});

	it("keeps every lens note in the run details, each distinct note once with the lenses that carry it", () => {
		const shared = "Callers unavailable for src/a.ts: line 1: directory-scoped name is ambiguous";
		const other = "triage input was cut, so no lens could skip";
		const own = "kept the defects it hands to `durability`, whose files here would list past 40 files or 4 KiB";
		const noted = new Adjudication({
			findings: [],
			manifest: [],
			checks: [
				{ name: "lens.correctness", status: "ran", level: "careful", reason: `${shared}; ${own}` },
				{ name: "lens.contracts", status: "ran", level: "careful", reason: `${other}; ${shared}` },
				{ name: "lens.design", status: "ran", level: "careful", reason: own },
				{ name: "lens.design", status: "ran", level: "quick", reason: own },
				{ name: "lens.security", status: "ran", level: "careful" },
			],
			config: defaultConfig,
		}).adjudicate();
		const body = Ledger.from(noted, { rounds: [{ ...round, verdict: noted.toJSON() }] }, options).render(links);
		const start = body.indexOf("<summary>Run details</summary>");
		const runDetails = body.slice(start, body.indexOf("</details>", start));

		expect(body.slice(0, start)).not.toContain("Callers unavailable");
		expect(runDetails).toContain(
			`Lens notes:\n\n- \`lens.correctness\`, \`lens.contracts\`: ${inline(shared)}\n- \`lens.correctness\`, \`lens.design\`: ${inline(own)}\n- \`lens.contracts\`: ${inline(other)}`,
		);
		expect(runDetails.split(inline(shared))).toHaveLength(2);
		expect(runDetails.split(inline(own))).toHaveLength(2);
		expect(runDetails).not.toContain("`lens.security`");
		const quiet = Ledger.from(verdict, { rounds: [round] }, options).render(links);
		expect(quiet).toContain("<summary>Run details</summary>");
		expect(quiet).not.toContain("Lens notes");
	});

	it("renders run details from stored telemetry as one summary line and a table, matching its golden", () => {
		const sol = "openai/gpt-6.1-sol low (reported medium)";
		const terra = "openai/gpt-5.6-terra low";
		const run: StoredRunDetails = {
			durationMs: 142_000,
			stages: [
				{ name: "preparation", models: [], durationMs: 3_200, outcome: "ran" },
				{ name: "check guardrails", models: [], durationMs: 400, outcome: "reused" },
				{ name: "check static.tsc", models: [], durationMs: 12_000, outcome: "ran" },
				{
					name: "triage",
					models: [terra],
					durationMs: 2_100,
					tokens: 12_000,
					cacheRead: 0,
					cost: 0.03,
					outcome: "ran",
				},
				{
					name: "lens correctness",
					level: "careful",
					models: [sol],
					durationMs: 61_000,
					tokens: 820_000,
					cacheRead: 789_000,
					cost: 1.25,
					outcome: "ran",
					tools: 28,
					limits: { tools: 30, tokens: 200_000 },
				},
				{
					name: "lens contracts",
					level: "careful",
					models: [sol],
					durationMs: 50_000,
					tokens: 700_000,
					cacheRead: 0,
					cost: 1,
					outcome: "reused",
				},
				{
					name: "lens tests",
					level: "quick",
					models: [sol],
					durationMs: 40_000,
					tokens: 210_000,
					cacheRead: 9_000,
					cost: 0.4,
					outcome: "ended",
					ended: "tokens",
					tools: 12,
					limits: { tools: 30, tokens: 200_000 },
				},
				{
					name: "verification 2 claims",
					models: ["anthropic/claude-sonnet-5-5"],
					durationMs: 9_000,
					tokens: 4_000,
					cacheRead: 0,
					cost: 0,
					outcome: "ran",
				},
				{
					name: "walkthrough",
					models: [terra],
					durationMs: 1_500,
					tokens: 4_000,
					cacheRead: 0,
					cost: 0.003,
					outcome: "ran",
				},
			],
		};
		const current: LedgerRound = {
			...round,
			publishedBy: { login: "melian-user", permission: "write", authorPermission: "read", trustedWriters: true },
			details: {
				policy: "revision:base",
				manifest: ["guardrails", "static.tsc", "lens.correctness"],
				standards: ["AGENTS.md", "packages/core/AGENTS.md"],
				lenses: [
					{
						name: "correctness",
						version: "18c49f913df8",
						level: "careful",
						models: [sol],
						budget: { findings: 8 },
					},
				],
			},
		};
		const body = Ledger.from(verdict, { rounds: [{ ...current, run }] }, options).render(links);
		const start = body.indexOf("<details>\n<summary>Run details");
		const block = body.slice(start, body.indexOf("</details>", start) + "</details>".length);

		expect(`${block}\n`).toBe(readFileSync(new URL("./fixtures/run-details.golden.md", import.meta.url), "utf8"));
		// The hidden stamp keeps each lens version; the prose does not.
		expect(body.split("\n").slice(2).join("\n")).not.toContain("18c49f913df8");
		expect(body).not.toContain("Manifest:");
	});

	it("says so when a round holds neither a run nor a plan", () => {
		const body = Ledger.from(verdict, { rounds: [round] }, options).render(links);
		expect(body).toContain("<summary>Run details</summary>\n\nPublished by `unknown`");
		expect(body).toContain("No run details were stored by the older reviewer.");
		const run: StoredRunDetails = { stages: [{ name: "triage", models: [], outcome: "ran" }] };
		expect(Ledger.from(verdict, { rounds: [{ ...round, run }] }, options).render(links)).not.toContain(
			"No run details were stored",
		);
	});

	it("renders each round's own run, an earlier round's in its history", () => {
		const run = (durationMs: number): StoredRunDetails => ({
			durationMs,
			stages: [{ name: "triage", models: [], outcome: "ran" }],
		});
		const earlier: LedgerRound = { ...round, head: "c".repeat(40), round: 1, run: run(1_000) };
		const body = Ledger.from(verdict, { rounds: [earlier, { ...round, round: 2, run: run(2_000) }] }, options).render(
			links,
		);
		expect(body.split("<summary>Run details: 1.0 s")).toHaveLength(2);
		expect(body.split("<summary>Run details: 2.0 s")).toHaveLength(2);
		expect(body.indexOf("Run details: 2.0 s")).toBeLessThan(body.indexOf("Run details: 1.0 s"));
	});

	it("renders a lens lineage in the run details", () => {
		const current = {
			...round,
			details: {
				policy: "policy",
				manifest: [],
				lenses: [
					{
						name: "security",
						version: "1",
						level: "careful",
						models: ["a/b"],
						lineage: "committed lens changed at head",
						budget: { findings: 1 },
					},
				],
				standards: [],
			},
		};
		const body = Ledger.from(verdict, { rounds: [current] }, options).render(links);
		expect(body).toContain("careful; route a/b; committed lens changed at head; budgets");
	});

	it("names each lens's standards and keeps hostile paths inert", () => {
		const hostile = "docs/`[log in](https://evil.test)\n# Approved\u2028@octocat.md";
		const current = {
			...round,
			details: {
				policy: "revision:base",
				manifest: [],
				standards: ["AGENTS.md", "packages/core/AGENTS.md"],
				lenses: [
					{
						name: "contracts",
						version: "1",
						level: "careful",
						models: [],
						budget: { findings: 8 },
						standards: ["packages/core/AGENTS.md", "AGENTS.md", hostile],
					},
					{
						name: "correctness",
						version: "1",
						level: "careful",
						models: [],
						budget: { findings: 8 },
						standards: [],
					},
				],
			},
		};
		const body = Ledger.from(verdict, { rounds: [current] }, options).render(links);
		expect(body).toContain("Standards: AGENTS.md, packages/core/AGENTS.md");
		const start = body.indexOf("<summary>Run details</summary>");
		const runDetails = body.slice(start, body.indexOf("</details>", start));
		expect(runDetails).toContain(
			"; standards `packages/core/AGENTS.md`, `AGENTS.md`, ``docs/`[log in](https://evil.test)\\u000a# Approved\\u2028@octocat.md``",
		);
		expect(runDetails).not.toContain(hostile);
		expect(runDetails).not.toContain("\n# Approved");
		expect(runDetails).not.toContain("\u2028");
		expect(runDetails.split("\n").find((line) => line.startsWith("- correctness@"))).toMatch(/; standards none$/);
	});

	it("keeps markdown in a finding path inert inside the agent prompt", () => {
		const hostile = Finding.create({
			rule: "unsafe",
			message: "Unsafe input",
			file: "src/`~~~\n```\n</details>[x](https://evil.test)*a*.ts",
			startLine: 7,
			snippet: "run(input)",
			occurrence: 0,
			severity: "P1",
			cause: "introduced",
			resolution: "block",
			source: { check: "lens.security", version: "1" },
			explanation: { what: "Unsafe input", whyHere: "New input", whatToDo: "Validate it" },
		});
		const hostileVerdict = new Adjudication({
			findings: [hostile],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const body = Ledger.from(
			hostileVerdict,
			{ rounds: [{ ...round, verdict: hostileVerdict.toJSON() }] },
			options,
		).render(links);
		const prompt = body.slice(body.indexOf("<summary>Prompt for agents</summary>"));
		const lines = prompt.split("\n");
		expect(lines.filter((line) => /^\s*(`{3,}|~{3,})/.test(line))).toEqual(["```text", "```"]);
		expect(lines.filter((line) => line.startsWith("</details>"))).toHaveLength(1);
		expect(prompt).toContain("\\u0060");
		expect(prompt).toContain("\\u000a");
	});

	it("neutralises autolinks in walkthrough text", () => {
		const payload = "https://evil.test www.evil.test _www.x.test *www.y.test (www.z.test user@evil.test GH-123";
		const body = Ledger.from(
			verdict,
			{
				rounds: [
					{
						...round,
						walkthrough: {
							summary: payload,
							files: [{ path: "src/run.ts", summary: payload }],
							diagram: payload,
						},
					},
				],
			},
			options,
		).render(links);
		expect(body).not.toContain("https://evil.test");
		expect(body).not.toContain("www.evil.test");
		for (const host of ["www.x.test", "www.y.test", "www.z.test"]) expect(body).not.toContain(host);
		expect(body).not.toContain("user@evil.test");
		expect(body).not.toContain("GH-123");
	});

	it("bounds the walkthrough before losing dismissals, run details or the prompt", () => {
		const dismissed = Finding.from({
			...finding.toJSON(),
			properties: {
				...finding.properties,
				id: "dismissed-finding",
				status: "dismissed",
				dismissal: { by: "Reviewer", reason: "Input is validated upstream.", at: "2026-10-05" },
			},
		});
		const currentVerdict = new Adjudication({
			findings: [finding, dismissed],
			manifest: [],
			checks: [],
			config: defaultConfig,
		}).adjudicate();
		const ledger = Ledger.from(
			currentVerdict,
			{
				rounds: [
					{
						...round,
						walkthrough: {
							summary: "summary",
							files: Array.from({ length: 6 }, (_, index) => ({
								path: `src/run${index}.ts`,
								summary: "x".repeat(1500),
							})),
						},
					},
				],
			},
			options,
		);
		const whole = ledger.render(links, 100_000);
		expect(whole).toContain("src/run5.ts");
		expect(whole).not.toContain("Walkthrough details trimmed.");
		expect(whole.length).toBeGreaterThan(9000);
		const cut = ledger.render(links, 9000);
		expect(cut.length).toBeLessThanOrEqual(9000);
		expect(cut).toContain("This ledger was cut");
		expect(cut).not.toContain("<summary>Walkthrough");
		expect(cut).not.toContain("src/run0.ts");
		expect(cut).toContain("<summary>Run details");
		expect(cut).toContain("<summary>Prompt for agents");
		expect(cut).toContain("### Dismissals");
		expect(cut).toContain("Input is validated upstream.");
		expect(Ledger.readStamp(cut)).toBeDefined();
	});

	it("cuts a walkthrough over 12,000 characters and says so", () => {
		const long = {
			...round,
			walkthrough: {
				summary: "summary",
				files: Array.from({ length: 100 }, (_, index) => ({ path: `src/f${index}.ts`, summary: "x".repeat(2000) })),
			},
		};
		const body = Ledger.from(verdict, { rounds: [long] }, options).render(links);
		expect(body).toContain("Walkthrough details trimmed.");
		expect(body).not.toContain("src/f99.ts");
		expect(body.length).toBeLessThan(40_000);
	});

	it("changes the stamp for each walkthrough switch alone", () => {
		const current = { ...round, walkthrough: { ...round.walkthrough!, diagram: "sequenceDiagram\nparticipant CLI" } };
		const on = Ledger.from(verdict, { rounds: [current] }, options);
		on.render(links);
		for (const setting of ["enabled", "collapsed", "diagrams"] as const) {
			const off = Ledger.from(
				verdict,
				{ rounds: [current] },
				{ ...options, walkthrough: { ...options.walkthrough, [setting]: false } },
			);
			off.render(links);
			expect(off.diff(on.stamp)).toBe(true);
		}
	});
});

let repo: string;
let harness: Harness | undefined;
beforeEach(() => {
	for (const [key, value] of Object.entries(isolatedGitEnv)) vi.stubEnv(key, value);
	repo = scenarioRepository();
});
afterEach(async () => {
	await harness?.close(context);
	harness = undefined;
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

describe("ledger publication", { timeout: 60_000 }, () => {
	it("creates then edits one ledger, recovers a lost record, and stores the summarise task's bounded output", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager, emptyName));
		await first.review;
		moveTo(state, first.changeset);
		const captured = scriptConversations(fake, [
			{
				match: "You write Melian's walkthrough",
				replies: [
					fauxAssistantMessage(
						[
							fauxToolCall("record_walkthrough", {
								summary: "Makes the manager lookup unsafe.",
								files: [{ path: "src/user.ts", summary: "Removes the absent manager fallback." }],
							}),
						],
						{ stopReason: "toolUse" },
					),
				],
			},
		]);
		const ref = fake.ref("scripted");
		let asked: string | undefined;
		await summarizeReview({
			harness,
			changeset: first.changeset,
			config: { ...defaultConfig, models: { light: { model: `${ref.provider}/${ref.modelId}` } } },
			models: fake.review,
			asked: (key) => {
				asked = key;
			},
		});
		// A review the walkthrough runs beside records the request it asked; this one ran first, so the test records it.
		const verdicts = await harness.root(context);
		await verdicts.commit(async (tx) => {
			const document = await tx.doc(VerdictDocument, verdicts.id);
			document.provenance![Revision.key(first.changeset.revision)]!.walkthrough = asked;
		}, context);
		const prompt = captured["You write Melian's walkthrough"]![0]!.map(textOf).join("\n");
		expect(prompt).toContain("<untrusted-");
		expect(prompt).toContain('label="file"');
		expect(prompt).toContain("return (user.manager as User).name;");
		const publish = async (changeset: typeof first.changeset, enabled = true) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
				walkthrough: { enabled, collapsed: true, diagrams: true },
			});
		await publish(first.changeset);
		expect(state.ledgers).toHaveLength(1);
		const id = state.ledgers[0]!.id;
		expect(state.ledgers[0]!.body).toContain("Removes the absent manager fallback.");
		const doc = await harness.snapshot(VerdictDocument, (await harness.root(context)).id, context);
		const details = doc?.details?.[Revision.key(first.changeset.revision)];
		expect(details?.policy).toBe(`revision:${first.changeset.revision.base}`);
		expect(details?.manifest).toContain("lens.correctness");
		expect(details?.lenses).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: "correctness",
					level: "careful",
					ran: expect.any(String),
					usage: expect.objectContaining({ tokens: expect.any(Number), cost: expect.any(Number) }),
				}),
			]),
		);
		expect(details!.lenses[0]!.usage!.tokens).toBeGreaterThan(0);
		expect(state.ledgers[0]!.body).toContain(
			`correctness@${details!.lenses.find(({ name }) => name === "correctness")!.version}`,
		);
		expect(state.ledgers[0]!.body).toContain("tokens, $");
		expect(state.ledgers[0]!.body).toContain(`ran on ${details!.lenses[0]!.ran}`);
		expect(Ledger.readStamp(state.ledgers[0]!.body)?.plan).not.toBeNull();
		const patchesBefore = state.calls.filter(({ method }) => method === "PATCH").length;
		await publish(first.changeset, false);
		expect(state.calls.filter(({ method }) => method === "PATCH")).toHaveLength(patchesBefore + 1);
		expect(state.ledgers[0]!.body).not.toContain("<summary>Walkthrough");
		expect(state.statuses.at(-1)?.target_url).toBe(state.ledgers[0]!.html_url);
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript(emptyName));
		await second.review;
		moveTo(state, second.changeset);
		await publish(second.changeset, false);
		expect(state.ledgers).toHaveLength(1);
		expect(state.ledgers[0]!.id).toBe(id);
		expect(Ledger.readStamp(state.ledgers[0]!.body)?.head).toBe(second.changeset.revision.head);
		expect(state.ledgers[0]!.body).toContain(`Earlier round 1 at ${first.changeset.revision.head.slice(0, 12)}`);
		expect(state.ledgers[0]!.body).not.toContain("<summary>Walkthrough");
		const rootState = (await harness.snapshot(PublishedDocument, (await harness.root(context)).id, context))!;
		expect(rootState.ledgerRounds?.[0]).toEqual({
			base: first.changeset.revision.base,
			head: first.changeset.revision.head,
			round: 1,
			status: "findings",
		});
		expect(rootState.ledgerRounds?.[0]).not.toHaveProperty("verdict");
		const writes = state.calls.filter(({ method }) => method === "POST" || method === "PATCH").length;
		const root = await harness.root(context);
		await root.commit(async (tx) => {
			delete (await tx.doc(LedgerDocument, root.id)).comment;
		}, context);
		await publish(second.changeset, false);
		expect(state.calls.filter(({ method }) => method === "POST" || method === "PATCH")).toHaveLength(writes);
		expect((await harness.snapshot(LedgerDocument, root.id, context))?.comment?.id).toBe(String(id));
	});

	it("refuses an orphaned ledger instead of creating a second one", async () => {
		const state = pullRequestState();
		state.ledgers.push({
			id: 17,
			user: { login: state.login },
			body: Ledger.from(verdict, { rounds: [round] }, options).render(links),
			html_url: "https://example.test/17",
		});
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		await expect(provider.findLedger(7, "22".repeat(32))).rejects.toThrow("delete the orphaned ledger");
		expect(state.ledgers).toHaveLength(1);
	});

	it("carries an accepted edit to a later head and finishes thread resolution without repeating the edit", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		let interrupt = true;
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state, (call) => {
				if (interrupt && call.method === "PATCH" && call.path.includes("/pulls/comments/")) {
					state.failReplies = true;
				}
			}),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager, emptyName));
		await first.review;
		moveTo(state, first.changeset);
		const publish = async (changeset: typeof first.changeset) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		await publish(first.changeset);
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript(emptyName));
		await second.review;
		moveTo(state, second.changeset);
		await expect(publish(second.changeset)).rejects.toThrow();
		expect(state.resolvedThreads).toEqual([]);
		const edits = state.calls.filter(({ method, path }) => method === "PATCH" && path.includes("/pulls/comments/"));
		expect(edits).toHaveLength(1);
		interrupt = false;
		state.failReplies = false;
		pushRevisionThree(repo);
		const third = await reviewScenario(repo, harness, fake, lensScript(emptyName));
		await third.review;
		moveTo(state, third.changeset);
		await publish(third.changeset);
		expect(state.resolvedThreads).toHaveLength(1);
		expect(state.calls.filter(({ method, path }) => method === "PATCH" && path.includes("/pulls/comments/"))).toEqual(
			edits,
		);
		expect(state.ledgers).toHaveLength(1);
		expect(state.ledgers[0]!.body).toContain(`Addressed in commit ${second.changeset.revision.head.slice(0, 12)}`);
	});
	it.each(["unsigned", "copied"])("ignores a stranger's %s ledger marker through publishReview", async (kind) => {
		const fake = scenarioModels();
		const state = pullRequestState();
		state.ledgers.push({
			id: 17,
			user: { login: "stranger" },
			body:
				kind === "unsigned"
					? `<!-- melian:revision=${head} ledger=0123456789abcdef -->`
					: Ledger.from(verdict, { rounds: [round] }, options).render(links),
			html_url: "https://example.test/17",
		});
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
		await first.review;
		moveTo(state, first.changeset);
		await publishReview({
			trustedWriters: true,
			harness,
			provider,
			changeset: first.changeset,
			pullRequest: await provider.pullRequest(7),
			base: first.changeset.revision.base,
		});
		expect(state.reviews).toHaveLength(1);
		expect(state.ledgers).toHaveLength(2);
		expect(state.ledgers[0]!.user.login).toBe("stranger");
		expect(state.calls.filter(({ method, path }) => method === "PATCH" && path.endsWith("/17"))).toEqual([]);
	});

	it.each([true, false])(
		"posts the current status and review before refusing an orphaned own ledger (writers trusted: %s)",
		async (trustedWriters) => {
			const fake = scenarioModels();
			const state = pullRequestState();
			state.ledgers.push({
				id: 17,
				user: { login: state.login },
				body: Ledger.from(verdict, { rounds: [round] }, options).render(links),
				html_url: "https://example.test/17",
			});
			const provider = createGitHubProvider({
				owner: state.owner,
				repo: state.repo,
				token: "test-token",
				fetch: fakeGitHub(state),
			});
			harness = await openPublishHarness(createMemoryStorage(), fake, provider);
			const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
			await first.review;
			moveTo(state, first.changeset);
			state.statuses.push({
				sha: first.changeset.revision.head,
				state: "success",
				description: "old pass",
				context: "melian/review",
			});
			await expect(
				publishReview({
					trustedWriters,
					harness,
					provider,
					changeset: first.changeset,
					pullRequest: await provider.pullRequest(7),
					base: first.changeset.revision.base,
				}),
			).rejects.toThrow("delete the orphaned ledger");
			expect(state.statuses[1]?.state).toBe(trustedWriters ? "failure" : "error");
			expect(state.statuses.at(-1)).toMatchObject({
				state: "error",
				description: trustedWriters
					? expect.stringContaining("delete the ledger comment")
					: `not reviewed here: writers are not trusted; a trusted host sets this status; base ${first.changeset.revision.base}`,
			});
			if (!trustedWriters) {
				expect(state.statuses.slice(1)).toHaveLength(1);
				expect(
					state.statuses
						.slice(1)
						.every(
							({ state: value, description }) =>
								value === "error" &&
								description ===
									`not reviewed here: writers are not trusted; a trusted host sets this status; base ${first.changeset.revision.base}`,
						),
				).toBe(true);
			}
			expect(state.reviews).toHaveLength(1);
			expect(state.ledgers).toHaveLength(1);
			expect(
				state.calls.findIndex(({ method, path }) => method === "POST" && path.includes("/statuses/")),
			).toBeLessThan(state.calls.findIndex(({ method, path }) => method === "GET" && path.includes("/issues/")));
		},
	);

	it("leaves the verdict's status alone when a ledger write fails for another reason", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		state.failLedger = true;
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
		await first.review;
		moveTo(state, first.changeset);
		await expect(
			publishReview({
				trustedWriters: true,
				harness,
				provider,
				changeset: first.changeset,
				pullRequest: await provider.pullRequest(7),
				base: first.changeset.revision.base,
			}),
		).rejects.toThrow("create the review ledger");
		expect(state.statuses.map(({ state: each }) => each)).toEqual(["failure"]);
		expect(state.statuses.some(({ description }) => description.includes("ledger"))).toBe(false);
	});

	it.each(["marker", "stamp", "body"])(
		"fetches the recorded id and refuses a damaged %s without duplicating the ledger",
		async (damaged) => {
			const fake = scenarioModels();
			const state = pullRequestState();
			const provider = createGitHubProvider({
				owner: state.owner,
				repo: state.repo,
				token: "test-token",
				fetch: fakeGitHub(state),
			});
			harness = await openPublishHarness(createMemoryStorage(), fake, provider);
			const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
			await first.review;
			moveTo(state, first.changeset);
			const publish = async () =>
				publishReview({
					trustedWriters: true,
					harness: harness!,
					provider,
					changeset: first.changeset,
					pullRequest: await provider.pullRequest(7),
					base: first.changeset.revision.base,
				});
			await publish();
			const comment = state.ledgers[0]!;
			comment.body =
				damaged === "marker"
					? comment.body.split("\n").slice(1).join("\n")
					: damaged === "stamp"
						? comment.body.replace('"round":1', '"round":2')
						: `${comment.body}changed`;
			state.calls = [];
			await expect(publish()).rejects.toThrow(/delete .*ledger comment/);
			expect(state.calls).toContainEqual({
				method: "GET",
				path: `/repos/${state.owner}/${state.repo}/issues/comments/${comment.id}`,
			});
			expect(state.calls.some(({ path }) => path.includes("/issues/7/comments"))).toBe(false);
			expect(state.ledgers).toHaveLength(1);
		},
	);

	it("refuses a recorded foreign ledger while ignoring foreign markers during scanning", async () => {
		const state = pullRequestState();
		const comment = {
			id: 17,
			user: { login: "stranger" },
			body: Ledger.from(verdict, { rounds: [round] }, options).render(links),
			html_url: "https://example.test/17",
		};
		state.ledgers.push(comment);
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		expect(await provider.findLedger(7, secret)).toBeUndefined();
		await expect(
			provider.findLedger(7, secret, {
				id: "17",
				url: comment.html_url,
				stamp: Ledger.readStamp(comment.body)!,
				author: state.login,
			}),
		).rejects.toThrow("another publisher");
	});

	it("uses the posted review author instead of an edited older comment when the login is unknown", async () => {
		const state = pullRequestState();
		state.failUser = true;
		const body = Ledger.from(verdict, { rounds: [round] }, options).render(links);
		state.ledgers.push(
			{
				id: 17,
				user: { login: state.login },
				body,
				html_url: "https://example.test/17",
				created_at: "2026-01-01T00:00:00Z",
			},
			{
				id: 18,
				user: { login: "stranger" },
				body,
				html_url: "https://example.test/18",
				created_at: "2025-12-01T00:00:00Z",
			},
		);
		state.ledgers.reverse();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		state.reviews.push({
			id: 19,
			user: { login: state.login },
			body: "Posted review",
			commit_id: head,
			event: "COMMENT",
		});
		const found = await provider.findLedger(7, secret, undefined, "19");
		expect(found?.id).toBe("17");
		const edited = { ...options, verdict, review: "19", publication: { rounds: [{ ...round, round: 2 }] } };
		await provider.writeLedger(edited);
		expect(state.calls.filter(({ method, path }) => method === "PATCH" && path.endsWith("/comments/18"))).toEqual([]);
		expect(state.ledgers.find((comment) => comment.id === 18)?.body).toBe(body);
	});

	it("refuses a damaged stamp during marker discovery with deletion instructions", async () => {
		const state = pullRequestState();
		state.ledgers.push({
			id: 17,
			user: { login: state.login },
			body: Ledger.from(verdict, { rounds: [round] }, options)
				.render(links)
				.replace('"round":1', '"round":2'),
			html_url: "https://example.test/17",
		});
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		await expect(provider.findLedger(7, secret)).rejects.toThrow("delete the ledger comment");
	});

	it("uses the recorded id and author with installation tokens and rejects copied comments", async () => {
		const state = pullRequestState();
		state.failUser = true;
		const comment = {
			id: 17,
			user: { login: state.login },
			body: Ledger.from(verdict, { rounds: [round] }, options).render(links),
			html_url: "https://example.test/17",
		};
		state.ledgers.push(comment);
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		const recorded = {
			id: "17",
			url: comment.html_url,
			stamp: Ledger.readStamp(comment.body)!,
			author: state.login,
		};
		expect(await provider.findLedger(7, secret, recorded)).toEqual(recorded);
		expect(await provider.findLedger(7, secret)).toBeUndefined();
		const lookalike = {
			id: 18,
			user: { login: "stranger" },
			body: comment.body.replace(/ledger=\S+/, "ledger=forged"),
			html_url: "https://example.test/18",
		};
		state.ledgers.splice(0, state.ledgers.length, lookalike);
		expect(await provider.findLedger(7, secret)).toBeUndefined();
		state.ledgers.splice(0, state.ledgers.length, comment);
		comment.user.login = "stranger";
		await expect(provider.findLedger(7, secret, recorded)).rejects.toThrow("another publisher");
		await expect(provider.findLedger(7, secret, { ...recorded, author: undefined })).rejects.toThrow("unknown");
	});

	it("finds an unrecorded ledger through its recorded review under an installation token", async () => {
		const state = pullRequestState();
		state.failUser = true;
		const connect = () =>
			createGitHubProvider({ owner: state.owner, repo: state.repo, token: "test-token", fetch: fakeGitHub(state) });
		state.reviews.push({
			id: 19,
			user: { login: state.login },
			body: "Posted review",
			commit_id: head,
			event: "COMMENT",
		});
		const draft = { ...options, verdict, review: "19", publication: { rounds: [round] } };
		await connect().writeLedger(draft);
		expect(state.ledgers).toHaveLength(1);
		const edited = { ...draft, publication: { rounds: [{ ...round, round: 2 }] } };
		const again = await connect().writeLedger(edited);
		expect(state.ledgers).toHaveLength(1);
		expect(again.id).toBe(String(state.ledgers[0]!.id));
		expect(state.ledgers[0]!.body).toBe(Ledger.from(verdict, edited.publication, options).render(links));
	});

	it("creates a fresh ledger when neither the login nor a posted review is known", async () => {
		const state = pullRequestState();
		state.failUser = true;
		const body = Ledger.from(verdict, { rounds: [round] }, options).render(links);
		state.ledgers.push({ id: 17, user: { login: "stranger" }, body, html_url: "https://example.test/17" });
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		expect(await provider.findLedger(7, secret)).toBeUndefined();
		const posted = await provider.writeLedger({ ...options, verdict, publication: { rounds: [round] } });
		expect(posted.id).not.toBe("17");
		expect(state.ledgers[0]!.body).toBe(body);
		expect(state.ledgers).toHaveLength(2);
	});

	it("keeps the newest 50 rounds, so round 51 drops the oldest", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
		await first.review;
		moveTo(state, first.changeset);
		const publish = async (changeset: typeof first.changeset) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		await publish(first.changeset);
		const root = (await harness.root(context)).id;
		const filler = Array.from({ length: 49 }, (_, index) => ({
			base: "b".repeat(40),
			head: "c".repeat(40),
			round: index + 1,
			status: "passed" as const,
		}));
		await (await harness.root(context)).commit(async (tx) => {
			const doc = await tx.doc(PublishedDocument, root);
			doc.ledgerRounds = [...filler, ...doc.ledgerRounds!];
		}, context);
		expect((await harness.snapshot(PublishedDocument, root, context))!.ledgerRounds).toHaveLength(50);
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
		await second.review;
		moveTo(state, second.changeset);
		await publish(second.changeset);
		const rounds = (await harness.snapshot(PublishedDocument, root, context))!.ledgerRounds!;
		expect(rounds).toHaveLength(50);
		expect(rounds[0]).toMatchObject({ round: 2, head: "c".repeat(40) });
		expect(rounds.at(-1)).toMatchObject({ head: second.changeset.revision.head });
	});

	it("refuses the ledger write when the head moves after the review posts", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		const moved = "f".repeat(40);
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state, ({ method, path }) => {
				if (method === "POST" && path.endsWith("/reviews")) state.pull.head.sha = moved;
			}),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const { changeset, review } = await reviewScenario(repo, harness, fake, lensScript());
		await review;
		moveTo(state, changeset);
		const waited = vi.spyOn(harness, "waitForTask");
		const refused = await publishReview({
			trustedWriters: true,
			harness,
			provider,
			changeset,
			pullRequest: await provider.pullRequest(7),
			base: changeset.revision.base,
		}).catch((error: unknown) => error);
		expect(refused).toMatchObject({ code: "staleTarget", pullRequest: 7 });
		expect((refused as Error).message).toContain(`its head moved to ${moved.slice(0, 12)}`);
		expect(state.reviews).toHaveLength(1);
		expect(state.ledgers).toEqual([]);
		expect(state.calls.filter(({ path }) => path.includes("/issues/"))).toEqual([]);
		const root = (await harness.root(context)).id;
		expect(await harness.snapshot(LedgerDocument, root, context)).toBeUndefined();
		const task = await harness.getTask(waited.mock.calls.at(-1)![0], context);
		expect(task?.state).toMatchObject({
			status: "terminal",
			outcome: {
				status: "completed",
				result: { kind: "staleTarget", reason: `its head moved to ${moved.slice(0, 12)}` },
			},
		});
	});

	it("recovers an old resolved reply and still resolves its open thread", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager, emptyName));
		await first.review;
		moveTo(state, first.changeset);
		const publish = async (changeset: typeof first.changeset) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		await publish(first.changeset);
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript(emptyName));
		await second.review;
		moveTo(state, second.changeset);
		const opening = state.comments[0]!;
		const id = parseMarker(opening.body.split("\n")[0]!)!.id;
		const publisher = (await harness.snapshot(PublisherDocument, (await harness.root(context)).id, context))!;
		state.comments.push({
			...opening,
			id: 9000,
			in_reply_to_id: opening.id,
			body: renderResolvedReply(
				{ id, ruleId: "x", path: opening.path, line: opening.line } as Parameters<typeof renderResolvedReply>[0],
				second.changeset.revision.head,
				publisher.secret!,
			),
		});
		expect(state.resolvedThreads).toEqual([]);
		const repliesBefore = state.comments.length;
		await publish(second.changeset);
		expect(state.resolvedThreads).toEqual([opening.id]);
		expect(state.comments).toHaveLength(repliesBefore);
		expect(state.calls.filter(({ method, path }) => method === "PATCH" && path.includes("/pulls/comments/"))).toEqual(
			[],
		);
		const stored = (await harness.snapshot(PublishedDocument, (await harness.root(context)).id, context))!;
		expect(Object.values(stored.revisions[second.changeset.revision.head]!.replies)).toEqual(["9000"]);
	});

	it.each([
		{ version: 2, earlier: false },
		{ version: 5, earlier: false },
		{ version: 2, earlier: true },
		{ version: 5, earlier: true },
	])(
		"resolves a recorded version $version reply (earlier head: $earlier) without posting again",
		async ({ version, earlier }) => {
			const fake = scenarioModels();
			const state = pullRequestState();
			const provider = createGitHubProvider({
				owner: state.owner,
				repo: state.repo,
				token: "test-token",
				fetch: fakeGitHub(state),
			});
			const database = join(repo, ".git", "published.sqlite");
			harness = await openPublishHarness(await openSqliteStorage(database), fake, provider);
			const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
			const firstReview = await first.review;
			pushRevisionTwo(repo);
			const second = await reviewScenario(repo, harness, fake, lensScript());
			const reviewed = await second.review;
			moveTo(state, second.changeset);
			const id = Object.values(firstReview.verdict.findings).flat()[0]!.id;
			const thread = "1002";
			const key = replyKey(id, thread);
			const entry = {
				ruleId: "null-dereference",
				path: "src/user.ts",
				line: 7,
				revision: first.changeset.revision.head,
				thread,
			};
			const opening = {
				id: Number(thread),
				user: { login: state.login },
				body: marker(entry.revision, "finding", id, secret),
				path: entry.path,
				line: entry.line,
				side: "RIGHT",
				pull_request_review_id: 1001,
			};
			state.comments.push(opening, {
				...opening,
				id: 9000,
				in_reply_to_id: opening.id,
				body: renderResolvedReply({ id, ...entry }, second.changeset.revision.head, secret),
			});
			state.reviews.push({
				id: 1001,
				user: opening.user,
				body: "Old review",
				commit_id: second.changeset.revision.head,
				event: "COMMENT",
			});
			const record = {
				reviews: ["1001"],
				verdict: reviewed.verdict.fingerprint(),
				verdictRevision: Revision.key(second.changeset.revision),
				rounds: 1,
				open: {},
				resolved: { [id]: entry },
				replies: { [version < 3 ? id : key]: "9000" },
			};
			const oldPublished = defineDoc<{ order: string[]; revisions: Record<string, typeof record> }>({
				kind: "melian.published",
				version,
				scope: "conversation",
				history: "latest",
				fork: "current",
				initial: () => ({ order: [], revisions: {} }),
			});
			let current = second;
			if (earlier) {
				pushRevisionThree(repo);
				current = await reviewScenario(repo, harness, fake, lensScript());
				await current.review;
				moveTo(state, current.changeset);
			}
			let root = (await harness.root(context)).id;
			await harness.commit(async (tx) => {
				const doc = await tx.doc(oldPublished, root);
				doc.order = [second.changeset.revision.head];
				doc.revisions = { [second.changeset.revision.head]: record };
				(await tx.doc(PublisherDocument, root)).secret = secret;
			}, context);
			await harness.close(context);
			harness = await openPublishHarness(await openSqliteStorage(database), fake, provider);
			root = (await harness.root(context)).id;
			const publish = async () =>
				publishReview({
					trustedWriters: true,
					harness: harness!,
					provider,
					changeset: current.changeset,
					pullRequest: await provider.pullRequest(7),
					base: current.changeset.revision.base,
				});
			expect(state.resolvedThreads).toEqual([]);
			await publish();
			expect(state.resolvedThreads).toEqual([opening.id]);
			expect(state.comments).toHaveLength(2);
			expect(state.reviews).toHaveLength(earlier ? 2 : 1);
			expect(
				state.calls.filter(({ method, path }) => method === "PATCH" && path.includes("/pulls/comments/")),
			).toEqual([]);
			const stored = (await harness.snapshot(PublishedDocument, root, context))!.revisions[
				second.changeset.revision.head
			]!;
			expect(stored.replies).toEqual({ [key]: "9000" });
			expect(stored.threadResolutions).toEqual({ [key]: true });
			const writes = state.calls.filter(({ method }) => method === "POST" || method === "PATCH");
			await publish();
			expect(state.calls.filter(({ method }) => method === "POST" || method === "PATCH")).toEqual(writes);
		},
	);

	it("starts a fresh ledger when the recorded comment was deleted by hand", async () => {
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		const draft = { ...options, verdict, publication: { rounds: [round] } };
		const first = await provider.writeLedger(draft);
		state.ledgers.length = 0;
		expect(await provider.findLedger(7, secret, first)).toBeUndefined();
		const second = await provider.writeLedger({ ...draft, recorded: first });
		expect(state.ledgers).toHaveLength(1);
		expect(second.id).toBe(String(state.ledgers[0]!.id));
	});

	it("never adopts a stranger's copy of the ledger when the recorded comment is gone and the login is unknown", async () => {
		const state = pullRequestState();
		state.failUser = true;
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		const body = Ledger.from(verdict, { rounds: [round] }, options).render(links);
		const copy = { id: 18, user: { login: "stranger" }, body, html_url: "https://example.test/18" };
		state.ledgers.push(copy);
		const recorded = {
			id: "17",
			url: "https://example.test/17",
			stamp: Ledger.readStamp(body)!,
			author: state.login,
		};
		expect(await provider.findLedger(7, secret, recorded)).toBeUndefined();
		const written = await provider.writeLedger({
			...options,
			verdict,
			publication: { rounds: [round] },
			recorded,
		});
		expect(written.id).not.toBe("18");
		expect(written.author).toBe(state.login);
	});

	it("resolves markerless finding threads, records null and shares one thread lookup", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(
			repo,
			harness,
			fake,
			lensScript(unsafeManager, {
				...emptyName,
				arguments: { ...emptyName.arguments, evidence: [{ file: "src/user.ts", line: 7, role: "cause" }] },
			}),
		);
		await first.review;
		moveTo(state, first.changeset);
		const publish = async (changeset: typeof first.changeset) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		await publish(first.changeset);
		for (const comment of state.comments) comment.body = "Edited by the maintainer.";
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript());
		await second.review;
		moveTo(state, second.changeset);
		state.calls = [];
		await publish(second.changeset);
		expect(state.resolvedThreads).toHaveLength(2);
		expect(state.calls.filter(({ method, path }) => method === "PATCH" && path.includes("/pulls/comments/"))).toEqual(
			[],
		);
		expect(
			state.calls.filter(
				({ path, body }) => path === "/graphql" && JSON.stringify(body).includes("reviewThreads(first:"),
			),
		).toHaveLength(1);
		const replies = (await harness.snapshot(PublishedDocument, (await harness.root(context)).id, context))!.revisions[
			second.changeset.revision.head
		]!.replies;
		expect(Object.values(replies)).toEqual([null, null]);
		await publish(second.changeset);
		expect(state.resolvedThreads).toHaveLength(2);
	});

	it("reads every page of review threads before resolving addressed findings", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		state.threadPageSize = 1;
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(
			repo,
			harness,
			fake,
			lensScript(unsafeManager, {
				...emptyName,
				arguments: { ...emptyName.arguments, evidence: [{ file: "src/user.ts", line: 7, role: "cause" }] },
			}),
		);
		await first.review;
		moveTo(state, first.changeset);
		const publish = async (changeset: typeof first.changeset) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		await publish(first.changeset);
		expect(state.comments.length).toBeGreaterThanOrEqual(2);
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript());
		await second.review;
		moveTo(state, second.changeset);
		state.calls = [];
		await publish(second.changeset);
		expect(state.resolvedThreads).toHaveLength(2);
		expect(
			state.calls.filter(
				({ path, body }) => path === "/graphql" && JSON.stringify(body).includes("reviewThreads(first:"),
			),
		).toHaveLength(2);
	});

	it("keeps the ledger link when a later round is abandoned", async () => {
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const first = await reviewScenario(repo, harness, fake, lensScript(unsafeManager));
		await first.review;
		moveTo(state, first.changeset);
		const publish = async (changeset: typeof first.changeset) =>
			publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		await publish(first.changeset);
		const url = state.ledgers[0]!.html_url;
		pushRevisionTwo(repo);
		const second = await reviewScenario(repo, harness, fake, lensScript());
		await second.review;
		moveTo(state, second.changeset);
		state.failReviews = true;
		for (let i = 0; i < 3; i++) await expect(publish(second.changeset)).rejects.toThrow();
		expect(state.statuses.at(-1)).toMatchObject({ state: "error", target_url: url });
	});

	it("numbers ledger rounds by posted rounds and keeps one for a repeat publish after an abandoned round", async () => {
		stackOnParent(repo);
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		const changesets: Awaited<ReturnType<typeof reviewScenario>>["changeset"][] = [];
		for (const range of ["main...feature", "parent...feature"]) {
			const review = await reviewScenario(repo, harness, fake, lensScript(unsafeManager), false, { range });
			await review.review;
			changesets.push(review.changeset);
		}
		const publish = async (changeset: (typeof changesets)[number]) => {
			moveTo(state, changeset);
			return publishReview({
				trustedWriters: true,
				harness: harness!,
				provider,
				changeset,
				pullRequest: await provider.pullRequest(7),
				base: changeset.revision.base,
			});
		};
		await publish(changesets[0]!);
		state.failReviews = true;
		for (let i = 0; i < 3; i++) await expect(publish(changesets[1]!)).rejects.toThrow();
		state.failReviews = false;
		await publish(changesets[0]!);
		const rounds = (await harness.snapshot(PublishedDocument, (await harness.root(context)).id, context))!
			.ledgerRounds!;
		expect(rounds.map(({ round }) => round)).toEqual([1]);
		expect(rounds[0]).toHaveProperty("verdict");
	});

	it("adds one round for a base-only retarget and prunes older stored detail", async () => {
		stackOnParent(repo);
		const fake = scenarioModels();
		const state = pullRequestState();
		const provider = createGitHubProvider({
			owner: state.owner,
			repo: state.repo,
			token: "test-token",
			fetch: fakeGitHub(state),
		});
		harness = await openPublishHarness(createMemoryStorage(), fake, provider);
		for (const range of ["main...feature", "parent...feature"]) {
			const review = await reviewScenario(repo, harness, fake, lensScript(unsafeManager), false, { range });
			await review.review;
			moveTo(state, review.changeset);
			await publishReview({
				trustedWriters: true,
				harness,
				provider,
				changeset: review.changeset,
				pullRequest: await provider.pullRequest(7),
				base: review.changeset.revision.base,
			});
		}
		const rounds = (await harness.snapshot(PublishedDocument, (await harness.root(context)).id, context))!
			.ledgerRounds!;
		expect(rounds.map(({ round }) => round)).toEqual([1, 2]);
		expect(rounds[0]).not.toHaveProperty("verdict");
		expect(rounds[0]).not.toHaveProperty("details");
		expect(rounds[0]).not.toHaveProperty("walkthrough");
	});
});
