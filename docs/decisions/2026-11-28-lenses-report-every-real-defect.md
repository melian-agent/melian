# Lenses report every real defect they meet, on a severity scale

Amends: [Restore the lens-boundaries clauses that partial supersessions retired](2026-11-08-restore-lens-boundaries-clauses.md), the clause "A lens hands a defect to a neighbour in the files the neighbour reviews among its own, and keeps it in the rest": a lens now reports a neighbour's defect it meets, and a hand-off names the neighbour's focus
Amends: [Restore the lens-boundaries clauses that partial supersessions retired](2026-11-08-restore-lens-boundaries-clauses.md), the clause that `conventions` "reports nothing when the repository has no standards": it still reports no standards finding then, but the review adds `melian/other-defect` to its rules, so it can report a real defect it meets
Amends: [A deleted guard stays with correctness](2026-10-05-deleted-guard-stays-with-correctness.md), the clause that "`correctness`'s hand-off to `removed-behaviour` leaves it a deleted rethrow or error branch": `correctness` reports one it meets, and the hand-off names it as `removed-behaviour`'s focus

That decision restates the hand-off clauses of [the per-file hand-offs decision](2026-10-05-per-file-hand-offs.md) and [the boundaries decision](2026-10-04-lens-backlog-boundaries.md), which are no longer active themselves.

Status: agreed by the maintainer on 2026-11-28, in the coordinator's session ("655 looks good, go ahead"), for [issue #655](https://github.com/melian-agent/melian/issues/655).

Choice: A lens reviews as the review of record does. It first learns what the change promises, then attacks each promise. It reports every real defect it meets, whichever lens would own it: under one of its own rules when one fits, and otherwise under `melian/other-defect`, a rule Melian defines for every lens beside `melian/injection-attempt`. It reports a suspicion it could not trace to its end too, saying which step it could not trace. Hand-offs now describe each neighbour's focus; they no longer tell the lens to leave a defect to the neighbour. Every lens rates a finding by what happens once the change is merged. A lens's own text defines its levels, and one common scale defines the levels it leaves out. The verifier judges every finding by the common scale and may lower by one step a finding whose own scenario does not meet its level. A document that describes a behaviour no longer refutes a claim that the behaviour breaks something.

## Problem

A lens held back. Its body told it to drop what it could not prove, to leave a defect no rule fits, and to leave a neighbour's defects to the neighbour. The review of record does none of that, and found more. Example: on five merged pull requests, [#597](https://github.com/melian-agent/melian/pull/597), [#601](https://github.com/melian-agent/melian/pull/601), [#604](https://github.com/melian-agent/melian/pull/604), [#625](https://github.com/melian-agent/melian/pull/625) and [#643](https://github.com/melian-agent/melian/pull/643), Melian found 35% of the 24 defects reviewers found at the time, and the review of record 42%.

## Measurement

The coordinator ran the rewrite as an uncommitted experiment, two blind passes on each of the five pull requests:

| Setting | Defects found | Cost per change | Blocking findings in ten runs (deserved) |
|---|---|---|---|
| `main` | 35% | $5.93 | 9 (3) |
| Rewritten lenses, no severity scale | 48% | $8.29 | 22 (6) |
| Rewritten lenses with the severity scale | 50% | $8.05 | 8 (3) |

Reporting outside the rules raised recall and, alone, more than doubled the blocks. The severity scale brought the blocks back to what `main` raised without losing a deserved one.

## Why a rule of Melian's

`report_finding` refuses a rule the lens does not declare, so the model reads the exact IDs and never guesses. A catch-all a lens had to declare would leave every repository lens without it. So `melian/other-defect` is defined once, as `melian/injection-attempt` is: the review adds it to every lens's rules, the policy section lists it with its description, and the hook accepts it. The `melian/` prefix keeps it apart from any rule a lens declares. It holds the lens's own severities; only the injection rule passes outside them. A finding under it is stored with the reporting lens's name, as Consequences says. Any other rule a lens does not declare is still refused.

## A lens's own levels and the common scale

A lens's text defines a level on a line of its own, `- P1: ...`, as every built-in lens's severity list does. The instructions define on the common scale each level the lens may report that its text leaves out, and, when its lowest is P1 or P2, each level below that, with the sentence that the lens reports such a defect at its lowest and the verifier may lower it one step. The maintainer ruled so on 2026-12-04, in the coordinator's session, [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659). Problem: the instructions defined each level twice, once in the lens's words and once in the common scale. Example: `contracts` read "P0: the repository will not compile, or a dependant fails on every call" and "P0: it loses or corrupts stored data, leaks a secret, or runs code an outside party supplied", and could not tell which held. Solution: the lens's own definition stands alone for its level.

- A repository lens with no list reads the common definition of every level it may report, and of each level below its lowest. A lens that defines only some reads the common definition of the rest. A lens that `extends` another inherits its body, and so its list, and reads only the levels below.
- A lens whose text defines its levels in another form, such as `* P1:` or prose, reads both definitions. Melian reads only the `- P<n>:` form, with one anchored pattern in `packages/core/src/lens.ts`.
- A conversation shown the policy without the lens's text, such as a prober's, reads every level on the common scale.
- Melian reads its own lens text here because the definitions have no structured field. Adding one would change every built-in lens's version, so every stored lens run would be asked again. [Issue #691](https://github.com/melian-agent/melian/issues/691) defers a single scale for every lens.

## Consequences

- A golden's expectation matches file and rule, so a live lens that reports a golden's defect under the catch-all scores it as noise until the expectation lists `melian/other-defect:<lens>` among its `alternativeRules`, under [the parity decision](2026-11-16-parity-is-with-the-review-of-record.md). A misses file names the catch-all the same way, with the lens.
- The goldens' raw precision under this text is 0.62 to 0.64, under the 0.8 bar of [the evals guideline](../guidelines/evals.md#scoring). The maintainer ruled on 2026-11-29, in the coordinator's session, [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659#issuecomment-7240434640), that this may merge below the bar, on [the classification](https://github.com/melian-agent/melian/pull/659#issuecomment-7236039662) that most unmatched findings are duplicates or real defects the answer key does not list. Recall on three merged pull requests was about 39% on `main` and about 53% with this text, over four runs each. [Issue #663](https://github.com/melian-agent/melian/issues/663) corrects the answer key.
- A finding under the catch-all is stored under `melian/other-defect:<lens>`, the rule with the name of the lens that reported it, by the maintainer's ruling of 2026-11-29, in the coordinator's session, [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659#issuecomment-7240434640). The model writes `melian/other-defect`, and `report_finding` adds the lens's name, so nothing the model supplies enters the finding's ID. Problem: a finding's ID hashes its path, rule, snippet and occurrence, and names no lens. Example: `correctness` and `contracts` each report a different defect on one line under the catch-all; the two reports share one ID, merge into one finding, and a dismissal of one dismisses the other. Solution: the lens's name is part of the rule, so two lenses' catch-all findings on one line are two findings, and one lens's two reports there are still one, as under every other rule. Not chosen: a kind the model supplies, which would vary between rounds, so a dismissal would stop carrying; and one shared rule. This changes the finding ID's key, as [the identity guideline](../guidelines/identity.md#core)'s row for it records. Nothing stored holds the catch-all, since it arrives with this decision.
- A lens request already holds its rendered instructions and the verifier's version follows its text, so stored runs under the old prompts are never reused; the first round after this lands asks every lens and the verifier again once.
- `findings:` budgets, routes, tiers and levels do not change here. The recall measurement ran at a findings budget of 50 for every lens, and [pull request #670](https://github.com/melian-agent/melian/pull/670) ships that budget.
