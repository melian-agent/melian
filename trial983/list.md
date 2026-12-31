# Findings to judge, for the trial on issue #983

87 findings on five past fixes, from two ways of reviewing each. They are shuffled within each fix. Which way made which is kept apart until you have finished.

Please don't open issue #983, the reviews on the pull requests these fixes belong to, or the shared records of them. Read the code at the fix's second commit, and its history up to there.

For each number, give:

1. **Real or noise.** Real means the problem exists at the second commit and is worth raising there. Name the line that settled it.
2. **How serious it is,** as P0 to P3, by your own reading.
3. **The group.** Give findings of one problem the same letter, within a fix.
4. **New or old lines.** Is the problem on a line this fix changed, caused by one, or there before?

Every commit is on `main`'s history or a pull request's branch: `git fetch origin 'refs/pull/*/head:refs/remotes/pr/*'` reaches them all.

# Fix f5297f098...2ccd3e626

## 1

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

This entry says the round's third finding, on lens versions in the probing invariant, 'waits on the maintainer'. The same change also adds `2026-12-20-issue-805-same-variant.md`, which records that same finding as resolved: the coordinator relayed that the ruling named the same lens, and the invariant was rewritten to say 'same lens variant'. The decision at line 100 already carries that resolution.

Why here: These two progress-log entries land together and contradict each other about whether the version question is still open. A reader of the log can't tell whether the line-100 invariant is settled or provisional.

Failure scenario: A maintainer reads the 2026-12-20 progress log for PR #857's head f5297f09. One entry says the version finding is still waiting on the maintainer. The next entry, in the same commit, says it was settled and the invariant now reads 'same lens variant'. The maintainer is told a question is pending with him that this same change records as already answered, so he may re-rule on it or treat the decision's line 100 as unsettled.

What to do: Drop the last sentence, or change it to point at the same-variant entry, saying the third finding was resolved by the coordinator's relay of the maintainer's ruling.

## 2

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

The probing invariant takes "the same lens variant" from the variant decision. A fresh sighting's probes may end an earlier probing sighting only when both are of the same variant, and the decision states that "a fresh sighting ... from another variant of the lens does not" make the finding a candidate. But the variant decision's last rule is a fallback: a record whose version no present variant has, and whose digest no present variant matches, "belongs to every variant of its name". That fallback was chosen to fail closed for owing (re-read rather than skip). Borrowed for the probing rule, it fails open: every variant counts as the same variant, so any variant's probes may end the sighting.

Why here: The rule exists so that only probes from the lens that raised a probing finding can end it, which is the maintainer's ruling. Folder variants of one name differ in scope, instructions and `prober` text. With the fallback, an earlier sighting from a variant that has since been edited, with its standards also changed, can be refuted by probes from a different folder's variant. The probing rows of the readers table name no such test.

Failure scenario: `trust-boundary-probes` has a root variant and a variant under `services/pay/.melian/lenses/`, with its own scope and `prober` text. In round 1 the pay variant sights finding F on `services/pay/x.ts` with probes, and no verifier judges it. Before round 2, a change edits the pay variant's LENS.md, which moves its version, and its standards, which moves its digest. The round-1 record now matches no present variant by version or digest, so under the variant decision it \"belongs to every variant\". In round 2 the root variant, which also covers `services/pay/x.ts`, sights F with its own probes. Under line 100 the root variant's record counts as \"a lens record of the same variant that holds a sighting of the same finding\". So the claim's `probed` names it, the verifier refutes F with the root variant's probes, and the pay variant's probing sighting ends. The decision says another variant's probes cannot do that.

What to do: For the probing rule, do not take the variant decision's "every variant" fallback. A probing sighting whose record no present variant claims by version or digest should be judged by no fresh claim, and should read not reviewed until its file changes or a dismissal applies. Add a readers-table test where a sighting from a vanished variant is not ended by another variant's probes.

## 3

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:1`

The entry's heading mentions issue #805 as bare text, and nothing in the entry links it. It links pull request #857 and issue #861 in its body but not #805. This is one of two instances in this change; the other is docs/progress-log/2026-12-20-issue-805-same-variant.md line 1.

Why here: AGENTS.md, Writing rules: "Link every GitHub issue and pull request you mention, in chat and docs. Only GitHub's own UI turns a bare number into a link."

Failure scenario: The rendered entry shows "Issue #805" as plain text. A reader who wants to see the issue whose decision got the two wording fixes has no link to follow, though the same entry links #857 and #861.

What to do: Link the issue in the heading or the body: `[issue #805](https://github.com/melian-agent/melian/issues/805)`.

## 4

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

This log says the round's third finding, on lens versions in the probing invariant, "waits on the maintainer". The other log added in this same change says the coordinator relayed the maintainer's answer, and the invariant was changed in this change to ask for the same variant. Both logs also say "Both now match the decision", but line 259 of the decision still says a probing lens's finding "is never a candidate". That is the wording this change corrected at line 171.

Why here: The progress log is the record the coordinator and later rounds read to learn what was settled. Two logs from one change contradict each other on whether the version question was resolved, and one claims a wording class fixed that still stands in "What this gives up".

Failure scenario: A reader of `docs/progress-log/` sees in `2026-12-20-issue-805-second-round-wording.md` that the lens-version question still waits on the maintainer. In `2026-12-20-issue-805-same-variant.md`, from the same commit, they read that it was ruled and applied. They cannot tell whether the same-variant invariant at line 100 is authorised. A reviewer who trusts the claim "Both now match the decision" still finds line 259 saying a probing lens's finding "is never a candidate", which contradicts lines 102 and 171.

What to do: Change the second-round log to say the third finding was resolved by the coordinator's relay (see the same-variant log), or merge the two logs. Change line 259 of the decision to match line 171: a probing finding is a candidate only when the round holds a fresh sighting from its probing variant with its probes.

## 5

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:259`

The last bullet of "What this gives up" says a probing lens's finding whose judgement lapsed "is never a candidate" and reads not reviewed until its file changes, a dismissal applies or, from (b), "its lens reruns with its probes". The decision's own invariant (line 102) makes such a finding a candidate when the round holds a fresh sighting from the same probing variant. Lines 112-114 say a silent rerun ends nothing, and only #855's explicit check ends the finding after one.

Why here: This is the wording the second-round-wording progress log says was corrected in "How it lands" ("a fresh sighting from its probing variant makes it one"). The same wrong claim survives here. Parts (a1), (a2) and (b) are to be built and tested from this decision. Someone reading this bullet could build a reader that never makes the finding a candidate, or one that clears it on any rerun with probes, silent or not. The readers table's probing-sighting test covers the first case but not the second.

Failure scenario: Round 1: a probing lens records finding F, and a verifier refutes it with `probed` naming that record. The verifier's committed route then changes, so the judgement lapses. Round 2: the probing variant reruns on F's file (owed by `probedFinding` from (b)) and reports F again with fresh probes. Under line 102, F is a candidate and the verifier judges it. Under line 259, F "is never a candidate", so the round reads not reviewed until the file changes. If line 259 is instead read as "a rerun with probes ends it", a silent rerun would clear F, which line 113 forbids. Code built from line 259 does one of these two wrong things.

What to do: Reword the bullet to match lines 102 and 112-114. A lapsed probing judgement becomes a candidate again only when a fresh sighting from the same probing variant, with its probes, is in the round. Otherwise it reads not reviewed until its file changes or a dismissal applies. A silent rerun ends it only once #855 lands.

## 6

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:37`

For a no-plan resume the decision says the resume 'computes the answer again before it attaches to anything', and that to do so it reads the `git:` store at the commit held in 'the first attempt's working state'. But the answer's hash 'joins the review's working-state key' (lines 68, 238), so the first attempt's working state is found under a key that needs the answer, while the answer needs the commit stored in that working state. The order is circular. The decision names no lookup by a key that leaves the answer out, such as the revision's index entry, where that commit could be read before the answer exists.

Why here: As written, a resume can't find the stored commit without the answer, so an implementation will most likely recompute from the current tip. If the tip moved, the answer differs and the review starts afresh. That throws away the resume the paragraph promises, and the readers-table test on line 212 ('A resume reads a `git:` store at the commit the first attempt read') can't be written against the stated key. Suspicion: I could not confirm how today's review finds its earlier tasks before request keys are built. If the revision's index entry (`Revision.key`) locates them without the answer, the decision only needs to say so.

Failure scenario: A host runs `melian review #42 --owed-from git:origin` with no plan. It reads `melian/state` at C1 and computes answer A1 with hash H1. Lens state is keyed under H1, and the process crashes. Meanwhile another round lands records, so the tip is C2. On resume, the review must compute the answer before attaching to anything (line 37). To read at C1 it needs the first attempt's working state, but that state is keyed by H1 (line 68), which it can only get by reading at C1. With no key-independent place for C1 in the decision, the resume reads C2, computes A2 ≠ A1, and starts afresh. The resume behaviour that line 37 and the line 212 test promise never happens.

What to do: Say where the first attempt's `melian/state` commit is stored and under which key the resume finds it: a key that leaves out the answer hash, such as the revision's index entry. Say that the answer hash joins only the keys of lens runs and verifier outcomes. Then line 37 and line 68 stop contradicting each other.

## 7

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:8`

The Status line calls this decision, for issue #805, "the second of three pull requests for issue #775's owed-only round". The same decision's "How it lands" section, and the part-issues progress log, say pull request #857 holds the decision alone and closes #805. They say the code comes later in (a1) #860, (a2) #861 and (b) #862, so the owed-only round now takes more than three pull requests.

Why here: A reader working out what #805 ships, or how many pull requests the owed-only round has left, gets two different answers from one document. The plan decision's matching "first of three" wording no longer counts the pull requests correctly either.

Failure scenario: Someone reads the Status line and takes #805's pull request to be the second of three that build #775's owed-only round, so they expect it to hold code. Lines 167–179 of the same file say part (a) splits into (a1) and (a2), and (b) is a separate issue. The part-issues log says #857 is the decision alone. So the round has at least four pull requests after #799's (#857, #860, #861, #862), and #857 holds no code. That contradicts "second of three".

What to do: Rewrite the Status line so it says this pull request is the decision alone and points to #860, #861 and #862 for the code. Alternatively, drop the "second of three" count.

## 8

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

The decision states the invariant 'a judgement ends a probing sighting only when its verifier had probes for that finding from the same lens variant', but the reader rule it specifies to enforce it only asks that `probed` name a lens record of the same variant that 'holds a sighting of the same finding'. A probing lens record (`probe: true`) can hold a sighting of F that rests on no probe: the planner's sighting under `<version>@<level>@planner`, which the decision itself says reports by reading and is a normal candidate (line 223), or a prober's sighting made by reading. Such a record has probe evidence for other findings only, yet naming it in `probed` satisfies the rule, so the claim also ends the earlier probing sighting of F.

Why here: The fresh-probes ruling (line 100) widened `probed` from 'that sighting's own record' to 'a later one', so the later record's sighting now grants authority over an earlier sighting that rested on probes. The 'coarse marker fails closed' argument on line 98 only covers the blocking direction; in this granting direction a coarse or planner sighting fails open: a verifier with no probes for F refutes F's earlier probe-backed sighting.

Failure scenario: Round 1: `trust-boundary` at `deep` (probe: true) reports F `secret-exposure` under its run's own source `<v>@deep`, resting on a failed probe; no verifier judges it, so F reads not reviewed. Round 2 (same variant, file now owed): the planner reports F by reading under `<v>@deep@planner`; the prober never probes F. The round-2 lens record states `probe: true` and holds a sighting of F. A claim with `from` = {round-1 pair, round-2 pair} and `probed` = [round-2 record] passes every stated check: probed ⊆ from, the round names the record, and the record 'holds a sighting of the same finding' from the same variant. The verifier, shown only the planner's reading and no probe for F, refutes it; the claim applies to the round-1 probing sighting and F reads refuted though no verifier ever saw a probe for it — exactly what the invariant forbids.

What to do: Require that the later record named in `probed` hold a probing sighting of F (run's own source, not `@planner`), and that the verifier was shown that sighting's probe evidence; say so in the rule and in the first path (line 102), and add a readers-table test where round 2's probing record holds only a planner sighting of F and the round-1 probing sighting stays unjudged.

## 9

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:257`

The 'What this gives up' bullet says a record that reaches `melian/state` by another route during a round makes the round's relay 'refuse its `covered` skip'. The relay rule (line 135) and its readers-table row (line 200) refuse the whole batch of any round whose account names a basis, whenever a changeset record past the basis is not the batch's own. The row ends 'a batch with a basis and no `covered` skip is checked the same way'.

Why here: The cost is understated. A reader of this section would think only rounds that skip a lens as `covered` lose their relay, and that other `--owed-from` rounds still land. In fact every `--owed-from` round's records are refused, including its lens records and verdict. Planning around (a2)'s workflow, for example sharing host dismissals in `melian/state`, depends on knowing this.

Failure scenario: An Actions round on PR #42 runs with `--owed-from git:origin` at basis C1. It skips no lens as `covered`, because every lens owed a file. While it runs, a host shares a dismissal of a #42 finding in `melian/state`, so the tip C2 holds a changeset record that is not at C1. By line 135 and line 200 the relay refuses the round's entire batch. The cost bullet on line 257 says only that the relay refuses the `covered` skip, which suggests this round, having no such skip, would relay normally.

What to do: Reword the bullet to say the relay refuses that round's whole batch, `covered` skip or not, since a changeset record landed past its basis that is not the batch's own.

## 10

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

The decision states the invariant 'a judgement ends a probing sighting only when its verifier had probes for that finding from the same lens variant', but the rule it gives the reader is weaker: a claim applies when its `probed` names a lens record of the same variant that 'holds a sighting of the same finding'. That test is per record, not per sighting. A rerun's lens record with `probe: true` can hold a sighting of F that carries no probe evidence for F: the planner's `@planner` sighting in the same record, which line 98 says reports by reading, or the run's own sighting made by reading, which line 98 calls a coarse marker that 'fails closed'. It fails closed only when deciding whether a sighting is probing. When deciding whether a verifier had probes for F, the same coarseness fails open. The first path (line 102) also lets such a fresh sighting make F a candidate, because it asks only for a fresh sighting 'from the same probing variant, with its probes' and never says the probes must be for F.

Why here: Under this rule a verifier that saw no probe evidence for F can refute F's earlier probing sighting, whose evidence rests only on probe reruns. F then stops counting in the host verdict, in the relay's `covered` computation, and in `RecordedRound`'s stored verdict. That is the outcome the decision's own invariant and the 'never refuted by a verifier without its evidence' promise in (a) are meant to rule out. (a1) and (a2) will implement the rule as written here, so the gap moves into code.

Failure scenario: Round 1: probing lens L (variant v) reports F at P1 from its own source. The evidence rests on a probe rerun, and no verifier judges it, so F is a standing, unjudged probing sighting. Round 2: L reruns on F's file under (b)'s `probedFinding`. Its run probes something else, and the planner in the same run reports F by reading as `@planner`, or the prober repeats F by reading without probing it. The lens record R2 states `probe: true` and holds a sighting of F. The head's text shapes this: the author can write the code so the lens restates the finding without reproducing it. Under the first path, F becomes a candidate because round 2 holds a fresh sighting from variant v in a probing record. The verifier is shown R2's probe evidence, none of which concerns F, and refutes F. The claim's `probed` = [R2]. R2 is in `from`, is named by the round, belongs to variant v, and 'holds a sighting of the same finding', so the reader applies the refutation to round 1's probing sighting too. F reads refuted, and the round's verdict goes from not reviewed to success, though no verifier ever had probes for F. Inferred, not traced: whether the `@planner` sighting shares the run's lens variant. The decision does not say. If it does not, the by-reading prober path alone still opens the gap.

What to do: State the reader rule per sighting. `probed` should name a record whose own non-planner sighting of F has probe evidence attached to F. Or, at the least, say that a `@planner` sighting, or a sighting with no probe evidence for F, neither makes F a candidate under the first path nor satisfies `probed`. Add a test row: a rerun record with `probe: true` whose only sighting of F is `@planner`, or by reading with no probe for F, does not let a refutation end the earlier probing sighting.

## 11

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

One sentence on line 100 says the same opening twice: "The reader takes `probed` only where each record it names is also in the claim's `from`, and the reader takes `probed` only where each record it names is a lens record the round naming the claim's verification record also names, so a claim cannot claim probes its round never ran." The words "the reader takes `probed` only where each record it names" come twice in a row, and the sentence runs to about 55 words.

Why here: AGENTS.md's writing rules say "Cut every word that is not doing work." and "If a sentence runs past about 25 words, find the seam." The repeated opening does no work, and it hides the fact that there are two separate conditions.

Failure scenario: A builder implementing (a1) from this paragraph meets two clauses that start the same way, and may read the second as a restatement of the first rather than a separate condition. They could then write a reader that checks only `from` membership and drops the check that the round names each record. The duplicated wording makes that misreading easy.

What to do: State the two conditions once, for example: "The reader takes `probed` only where each record it names is in the claim's `from` and is a lens record the round naming the claim's verification record also names. So a claim cannot claim probes its round never ran."

## 12

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

This progress log, added by this change, says the round's third finding, "on lens versions in the probing invariant, waits on the maintainer". The sibling log added in the same change (2026-12-20-issue-805-same-variant.md) says that question is settled: the coordinator relayed that the ruling named the same lens, not the same version. The decision text now drops the version from the invariant.

Why here: These two logs are the only written record of why the invariant changed. A reader of this log takes the version question as still open. A reader of the other takes it as ruled. Whichever log a later builder or coordinator reads first decides whether the decision's loosened invariant has a ruling behind it.

Failure scenario: A coordinator checks whether the issue #805 decision still has an open maintainer question before merging pull request #857. They read 2026-12-20-issue-805-second-round-wording.md, which says the lens-version finding "waits on the maintainer", and hold the merge, or ask the maintainer again. Meanwhile, 2026-12-20-issue-805-same-variant.md and decision line 100 treat the question as answered and have already loosened the invariant. One question gets two answers in the same commit.

What to do: Make the two logs agree. Either remove the 'waits on the maintainer' sentence and point to the same-variant log and the recorded ruling, or, if the ruling is still pending, say so in the same-variant log and keep the base invariant.

## 13

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

The invariant now uses the variant decision's notion of "the same lens variant" to decide when probes may end a probing sighting. That decision's last fallback says that a record matching no present variant, by version or by digest, "belongs to every variant of its name". The variant decision chose that fallback to fail closed, so that every variant owes the file. Used here, it fails open: probes from any variant of the name, including one with a different scope, would count as "the same lens variant" for that sighting and could end it. The 'What this gives up' bullet (line 253) names only the edited-lens cost, not this one.

Why here: The invariant exists so that no verifier without the right probes can refute a probing finding. Importing a fallback built to widen what is owed also widens what may judge.

Failure scenario: A lens named `correctness` has two probing variants, on `a/` and on `b/`. The `b/` variant sights finding F on `b/x.ts` unjudged in round 1. Then `b/`'s lens folder is edited so that both its version and its digest at `b/x.ts` change, or it is removed. Under 2026-12-16 the round 1 record now belongs to every variant of `correctness`. In round 2 the `a/` variant, whose scope also reaches `b/x.ts`, sights F with its own probes. Its claim's `probed` names that `a/` record. Read literally, the invariant counts that record as the same variant, so the claim ends the `b/` sighting on probes from a differently scoped variant. Step not traced: whether the reader will in fact reuse the variant decision's every-variant fallback for this check. Reading the implementation in issue #861's pull request, or a ruling, would settle it.

What to do: State in the invariant that a sighting the variant decision assigns to every variant of its name, because no variant matched, is judged by no variant's probes and reads not reviewed. Or list the case under 'What this gives up' with a ruling. Add a row to the readers table for it.

## 14

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

The probing invariant now defines "the same lens variant" as the variant decision's attribution. That attribution has a last-resort default: a record whose version matches no present variant, and whose digest at the file matches none either, "belongs to every variant of its name" (implemented in `CountedRead.speaksFor`, which returns true when `owner === undefined`). The variant decision chose that default because, for owing, it fails closed: an unattributable sighting makes every variant re-read. Used to decide who may *end* a probing sighting, the same default fails open. Any probing variant of the name, including one that is not the sighting's own, then counts as "the same variant", and its probes judge the sighting.

Why here: The base invariant (line 100 at base) needed probes from the same lens name, version and variant. Base line 102 said a fresh sighting "from another version or variant of the lens" does not make the finding a candidate. Head line 102 still says "another variant ... does not", but the definition it now borrows hands every unattributable record to every variant. So the decision contradicts itself, and the path it opens is the one the section exists to close: a verifier without that sighting's evidence refutes a probing finding. "What this gives up" (line 253) names only the edited-lens cost, not this one. The readers table (line 221) tests only the edited-lens case. The decision file was edited to fit the new reading.

Failure scenario: Round 1: the probing lens `trust-boundary` defined in `packages/.melian/lenses/` (version v1) sights finding F on `packages/x.ts` under digest D1. The verifier does not judge F. Between rounds, that folder's lens file is deleted, or edited so that its version and the file's standards digest both change (the standards that apply to x.ts change too), and the root `trust-boundary` variant (version v3) now applies to `packages/x.ts`. Round 2: the root variant's prober sights F again, with its own probes. By the head text, the round-1 record is the same variant as the root one: `speaksFor` finds no variant by version v1 or by digest D1, so `owner === undefined` and it returns true for every variant. So F becomes a candidate, the claim's `probed` names the root variant's record, and a refutation ends the round-1 probing sighting. That verifier saw only probes from a different lens prompt and scope. The base text forbade exactly this ("from another version or variant of the lens, does not"), and head line 102 still claims to forbid it. Result: a probing finding is refuted by a verifier that never had probes from its own lens, and the round can read success instead of not reviewed.

What to do: Keep the variant decision's attribution for owing, but give the judgement path its own fail-closed default. A probing sighting whose record can be attributed to no present variant by version or digest is judged by no variant's probes. It stays unjudged until #855's check or a dismissal ends it. State this in the invariant and in "What this gives up", and add a readers-table test: an earlier probing record whose version and digest match no present variant is not judged by a fresh sighting from another variant of its name.

## 15

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:100`

The probing invariant no longer requires probes from the same lens name, version and variant. It now requires probes from 'the same lens variant' as the variant decision defines it. That decision's attribution rule has a last-resort fallback: when neither the version nor the digest matches, a record 'belongs to every variant of its name'. The fallback was built to fail closed for owing, where more variants owe the file. Under the new judging invariant it fails open: an old probing sighting that falls into the fallback counts as the same variant as every present variant of its name. So probes from a different lens folder, with a different scope and prompt, can end it.

Why here: The base text pinned name, version and variant, which shut this path. The change imports an attribution rule designed for 'owe more' into a rule that decides when a verdict may end a blocking finding. The direction of failure flips from re-reading to clearing.

Failure scenario: Policy has `correctness` lens folders for `a/` and `b/`. Both run probes. In round 1 the `b/` variant, at version 3, reports a probing finding F on `b/x.ts` that cites `a/y.ts`, and no verifier judges it. Before round 2 the `b/` folder is edited, so version 3 is no longer present, and its digest at that file changes too. By the variant decision's rule the round-1 record now belongs to every variant of `correctness`. In round 2 the `a/` variant, a different folder with a different prompt, reports F and attaches its own probes. Under the new invariant that is a fresh sighting 'from the same probing variant', so F becomes a candidate. Its verifier sees only the `a/` lens's probes, refutes F, and the claim's `probed` names the `a/` record. The round-1 P0/P1 probing sighting is then ended, and the host verdict reads success, although no verifier ever saw probes from the lens that raised it. Under the base text, which required the same name, version and variant, F stayed unjudged and the round read not reviewed.

What to do: Say that for judging, a sighting matches a fresh record's variant only through the version or digest step. A record that falls to the 'every variant of its name' fallback matches no fresh probe, so it stays unjudged and not reviewed. Add a test row: an earlier probing sighting from a removed variant, plus a fresh probing sighting from another variant of the same name, does not end it.

## 16

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:88`

The new reader rule accepts a claim's model only "by its `accept` list or, with none, its model and fallbacks" of the committed verifier route, and never a preference file's route. Base defines a verifier route differently. Rule 1 of the verifier decision says a route is "the route's entries, then its `accept` entries". `verifierRoute` falls back to the heavy, medium, then light routes when no `verifier` tier is committed. A committed policy may also let a route be derived or overridden (`unavailable: derive`, `acceptOverridden`).

Why here: So a claim made by the very model base sends the candidate to can fail the new rule. That happens in three cases: the route's own `model` when an `accept` list leaves it out, any model in a repository with no committed `verifier` tier, which `config.ts` makes optional, and a route the policy allows to be derived or overridden. Each such claim is "no judgement now", so its finding is a candidate again in every round. The host verdict (line 147) then reads not reviewed for good, a probing finding's judgement lapses for good, and every judgement is re-asked each round.

Failure scenario: A repository's base `melian.yaml` sets `models: { heavy: { model: anthropic/claude-opus-5-5 } }` and has no `verifier` key, which `config.ts` makes optional. Base's `verifierRoute` falls back to the heavy route, so the verifier runs on Opus and records claims with model `anthropic/claude-opus-5-5`. Under line 88 no committed verifier route exists to accept that model, so every claim is \"no judgement now\". Every judged finding is a candidate again in the next round, and the round that judged it reads its own claim as lapsed. Its host verdict is \"not reviewed\" (a candidate stayed unjudged), and that repeats in every round. The same happens with `verifier: { model: X, accept: [Y] }`: base sends the candidate to X first, X judges, and the new rule rejects X's claim because an `accept` list exists and X is not in it.

What to do: Accept exactly the models base's `verifierRoute` would send the candidate to under the policy commit the answer reads: the route's entries, then its `accept` entries, and heavy/medium/light when no verifier tier is set. Honour `acceptOverridden` and `derive` as the plan does. Add tests for a route whose `accept` omits its `model`, and for a policy with no `verifier` tier.

## 17

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:37`

With no plan, a resumed review reads the `git:` store "at the commit the first attempt's working state holds". But the working-state key includes the answer's hash (lines 68 and 238), and the answer is computed from that store commit. To find the first attempt's working state, the review needs the key, which needs the answer, which needs the commit stored in that working state. The decision does not say how a resume finds the earlier attempt's commit, or how it tells a resume from a new review of the same revision.

Why here: Only two readings are possible, and each breaks a promise. (1) The commit is found by something coarser than the full key, such as the revision. Then every later `--owed-from` review of that revision is taken for a "resume" and reads the first attempt's old `melian/state` commit. It never sees records written since, such as another round's injection sighting, a standing blocking finding, or a judgement, and the host verdict passes on stale state. (2) It is found by the full key. Then the resume can never find it, and "a resume reads a git: store at that commit" is not buildable as written. Line 37 claims an identity it cannot establish.

Failure scenario: A builder runs `melian review "#N" --owed-from git:origin` on a host at revision R. It reads `melian/state` at commit S1, and its answer owes nothing for `src/a.ts`. Later, the Actions round of the same revision lands a record at S2: a trust-boundary P1 confirmed on `src/a.ts`, or an injection sighting that voids an earlier read. The builder reruns the same command. Under reading (1), the review counts as a resume of the first attempt and reads the `git:` store at S1, as line 37 says, so the new records are absent. The answer still owes nothing and holds no standing blocking finding, and the host verdict is success. A fresh read at S2 would fail, or owe the voided file. Under reading (2) no resume can find S1 at all, so the documented resume path never happens.

What to do: Say which key holds the first attempt's store commit, and make it identify the attempt, not the revision: the attempt's own run ID, or an explicit `--resume`. A new review must always fetch the current tip. Or drop the per-attempt commit: read the current tip on every run and let the answer hash decide whether a run attaches or starts afresh.

## 18

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:130`

Whether the relay and `RecordedRound` read a round at its basis depends only on the account's own label. With `basis: null`, the batch "relays as today" (line 60) and the round "reads as today" (line 141). Nothing checks that a round labelled `basis: null` actually ran its lenses on every changed file. The decision itself says the account-writing job is not trusted to state its basis honestly: "A `dir:` basis is a bare list of IDs, which the job that wrote the account could write, so no later reader trusts one."

Why here: Under that same threat model, the same job can write `basis: null` beside lens records whose `delivery` shows they were offered only their owed files. Base's `RecordedRound` decides from the round's own records. So such a round passes without counting findings that stand at the store's state, such as a P1 confirmed earlier on a file the lens was not offered. That is exactly the leniency the basis rule was added to prevent. A version 3 account ("take version 3 as before for everything else") is the same hole one version down: base's version-2 account decision records that the relay does not check which version an account declares.

Failure scenario: The round job runs an owed-only review. `lens.correctness` is offered only `src/b.ts`, and its record's `delivery` names only that file. A P1 finding confirmed in an earlier round still stands on `src/a.ts`. The account the job writes says `basis: null`, or declares payload version 3, through a bug or through the very forgery the `dir:` rule guards against. The relay sees `basis: null` and relays as today (line 60), with no basis read and no check of what the lens records were shown. `melian findings --records git:origin` reads the round \"as today\" (line 141): the correctness record ran and nothing in the round's own records blocks, so the round passes. The standing P1 on `src/a.ts`, which the decision says must fail such a round, is never counted.

What to do: Do not let the label decide. A reader taking a `basis: null` or version-3 round "as today" should require every lens record the round names to have been shown every changed file in its scope, as its `delivery` states. Otherwise it should read the round not reviewed. The relay should refuse such a batch the same way. Add a relay test with a `basis: null` account and a narrowed lens record.

## 19

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:88`

Whether a judgement applies now depends on "the present verifier version", which is a hash of the reading build's verifier text. `RecordedRound` then decides a stored round "as the host review decided it", by the reader's answer (line 141). So the stored round's verdict depends on which Melian build reads it, an input that is neither a record nor file state. The account's basis names the policy commit and store state, but not the verifier version the round was judged under. A later reader cannot reproduce the verdict the round acted on.

Why here: The records decision (ACTIVE) says every answer "is a function of the records alone and each file's present state". The head decision also promises that "the stored reading is never more lenient than the review that wrote it". With the verifier version as a hidden input, the stored reading of an unchanged round flips whenever main changes the verifier wording. `melian findings --records`, the report job's `rounds.json`, and comparisons over stored rounds then disagree with the status the round posted.

Failure scenario: Round R for pull request #N runs on main commit M1, with verifier version V1. Its account names basis B. A P1 finding is refuted, so R passes and the status goes green. Then main lands a change to `verifierText()`, so `verifierVersion` becomes V2 (base's key table notes that issue #493 moved the version this way). A coordinator now runs `melian findings "#N" --records git:origin` on M2's build. `RecordedRound` computes the answer at B plus R's records, and under line 88 every claim with version V1 is \"no judgement now\". The refuted P1 becomes an unjudged candidate, so R now reads \"not reviewed\" (line 147), or, for a confirmed P0, shifts its counts. The records and files are unchanged, but the stored verdict of the same round depends on the build that reads it.

What to do: Read a stored round's judgements against the verifier version and route its own round recorded. For example, the account's basis could name the verifier version the answer applied, or the claim's own `version` could be checked against the version the round's account names. Keep the present-version lapse for deciding what a *new* round owes and asks again.

## 20

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

The two progress-log entries this change adds contradict each other. The second-round-wording entry says the round's third finding, on lens versions in the probing invariant, 'waits on the maintainer'. The same-variant entry, added in the same change, says the coordinator relayed the maintainer's ruling and that the invariant was already rewritten to require the same variant. The decision text at line 100 is the version that rewrote it.

Why here: The progress log is the record of which findings are resolved and on whose authority. A reader cannot tell whether the version-to-variant change is ruled or still pending. That matters because the change loosens a rule that decides when a blocking probing finding can be cleared.

Failure scenario: A maintainer reads `docs/progress-log/2026-12-20-issue-805-second-round-wording.md` and concludes the lens-version question is still open. In the same commit the decision already relaxes the invariant from 'same lens name, version and variant' to 'same lens variant'. The relaxation could then land without the maintainer ruling on it, or be challenged later as unratified, because the log says both 'waits on the maintainer' and 'the coordinator relayed the ruling'.

What to do: Update the second-round-wording entry so it says the third finding was resolved by the coordinator's relay of 2026-12-20, recorded in the same-variant entry, or merge the two entries into one.

## 21

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:146`

The host verdict for an `--owed-from` review has three outcomes. It reads failure only when a standing lens finding, or a static or guardrail finding of this revision, *blocks*, and success otherwise. Nothing in the list covers a finding that resolves `acknowledge`. The decision says this verdict is what "the Actions status will read", and `RecordedRound` decides stored rounds by the same rules (line 141).

Why here: The ACTIVE acknowledge-status decision says an unresolved finding that resolves `acknowledge` fails `melian/review` just as a block does. It maps B + A > 0 to failure and keeps "blocking" to mean blocks alone. Three things resolve at acknowledge rather than block: policy notices, such as the `policy-change-review` guardrail on `.github/**`, the trust floor's refuted or lowered protected claims, and P2 findings under default policy. Under the new rules each of these reads success, which reopens exactly the hole that decision was written to close (pull request #117).

Failure scenario: A writer's pull request edits `.github/workflows/check.yml`. An earlier round raised the `policy-change-review` notice, which resolves `acknowledge`, and nobody dismissed it. A later push changes only `src/a.ts`. The round runs `melian review "#N" --owed-from git:origin`. The guardrail notice is either recomputed for this revision or carried, and it resolves `acknowledge`, not `block`. Under lines 147-149 nothing is owed past the lenses that reran, nothing blocks, and the verdict is `success`. `RecordedRound` decides the stored round the same way (line 141). So melian/review goes green while a policy notice is still unanswered, which the acknowledge-status decision forbids. The same thing happens with a trust-boundary P1 the verifier refuted in an earlier round: the trust floor holds that claim at acknowledge, and under these rules it passes silently.

What to do: State the verdict as the acknowledge-status rule does: failure when any counted, undismissed standing finding resolves `block` or `acknowledge`, protected refutations under the trust floor included. Add a readers-table row with a test where an owed-only round with one unresolved policy notice, or one refuted trust-boundary claim, fails.

## 22

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:113`

The new decision mentions issues and pull requests by bare number, with no link: `#855` on lines 113, 114, 172 and 254, `#807` on lines 155 and 177, `#847` on lines 165 and 176, and `#799` in the table on line 185. Each line is one instance of a single pattern, and there are eight instances in the file; this finding stands for all of them.

Why here: AGENTS.md says: "Link every GitHub issue and pull request you mention, in chat and docs. Only GitHub's own UI turns a bare number into a link." The rule says every mention, not the first mention in a section, and this file lives under `docs/`.

Failure scenario: A reader of the rendered decision on the repository's file view, or in an editor, reaches the bullet "Until #855 lands." on line 113 and sees plain text there, not a link. The bullet on line 254 under "What this gives up" and the table row on line 185 are read on their own, so the reader has to search the file, or GitHub, to find which issue or pull request is meant. The rule exists to prevent exactly that.

What to do: Turn each bare `#855`, `#807`, `#847` and `#799` into a link, such as `[issue #855](https://github.com/melian-agent/melian/issues/855)`. Or reword so the sentence points back to the linked mention instead of repeating the number.

## 23

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

This entry says the round's third finding, on lens versions in the probing invariant, "waits on the maintainer". The same change adds `2026-12-20-issue-805-same-variant.md`, which says that finding is settled: the coordinator relayed that the maintainer's ruling named the same lens, not the same version. The same change also rewrites the invariant to match.

Why here: Both entries are added by this change and bear the same date. A reader of the log at this head is told that a question is open with the maintainer when this change has already closed it on a relayed reading of his ruling. That misstates who decided and what is still pending.

Failure scenario: At head 2ccd3e62, a maintainer reads `docs/progress-log/` to see what #805 still needs from him. The second-round entry says the lens-version finding waits on him, so he takes it up again. The sibling entry and decision line 100 show it was already resolved, by the coordinator's relay, in this same change. He spends a ruling on a settled question, or the two entries disagree on whether the variant reading has his approval.

What to do: Drop the last sentence, or point it at the same-variant entry: "The round's third finding, on lens versions in the probing invariant, is in the same-variant entry."

## 24

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:259`

The last cost in "What this gives up" says a probing lens's finding whose judgement lapsed "is never a candidate" and reads not reviewed until "from (b), its lens reruns with its probes". The decision's own rule says otherwise in two ways. First, line 102 makes such a finding a candidate when this round also holds a fresh sighting from the same probing variant, with its probes. Second, lines 111-114 say a rerun that stays silent ends nothing until #855 lands. Under (b), a rerun only gives the lens a chance to sight the finding again; the rerun alone does not end the not-reviewed state.

Why here: Parts (a1), (a2) and (b) will be built from this decision. Someone building (b) from this cost line could make a probing rerun end the not-reviewed state, or leave such a finding out of candidate forming. Either one breaks the invariant the maintainer ruled on 2026-12-20. A progress log in this same change (2026-12-20-issue-805-second-round-wording.md) already fixed the same "never a candidate" wording in "How it lands", so this sentence is the copy that fix missed.

Failure scenario: Round 1: a probing lens P sights F and a verifier confirms it. Then the verifier's committed route changes, so F's judgement lapses. Round 2 under (b): `probedFinding` owes F's file to P again. P reruns with its probes and reports F again. Line 102 says F is now a candidate and the verifier judges it, but line 259 says such a finding "is never a candidate". If P's rerun is silent instead, line 259 reads as if the rerun ended the not-reviewed state, but lines 111-114 say F stays standing and unjudged until #855 lands. Someone building (b) or (a1) who follows line 259 either never forms the candidate or lets a silent rerun clear the block. Both contradict the maintainer's ruling of 2026-12-20, "805 lean on 855".

What to do: Reword it to match the body. For example: its judgement lapses; it is a candidate only when this round holds a fresh sighting from its probing variant with that variant's probes; until then it reads not reviewed until its file changes or a dismissal applies. From (b), its file is owed to its variant again, so a rerun can sight it afresh, and a silent rerun ends it only once #855 lands.

## 25

`docs/design.md:577`

The added design sentence says an account of payload version 4 names "the answer's basis, its policy commit and the records it read, which the relay and the stored-round reader check a `covered` skip against". That describes the superseded draft. The decision now says a `git:` basis names a `melian/state` commit, a whole store state, and not a list of records. A list of IDs is exactly what it rejects, because an account could leave out a record such as an injection sighting. The decision also says every round whose account names a basis is read at that basis, with or without a `covered` skip. Only a `dir:` basis is a list of IDs, and no later reader trusts it.

Why here: design.md is the summary that implementers of #860 and #861 read. Taken at face value it points them to an ID-list basis that is checked only on `covered` skips. That is the hole the third read and the basis-and-store-holes entry closed: a stored round that read only owed files would then miss findings standing at the basis.

Failure scenario: An implementer of #860 follows design.md. They write the account basis as the policy commit plus the list of record IDs the answer read, and have `RecordedRound` check it only when the round holds a `covered` skip. Now take a round that offered each lens only its owed files and skipped nothing, beside a P1 confirmed in an earlier round on a file it did not owe. `melian findings --records` reads it as today and does not count the P1, so it passes. The decision's test (line 132 onward and the readers table) requires that round to fail. A writer could also leave an injection sighting out of an ID-list basis, and the design text allows that.

What to do: Reword the design sentence along these lines: "names the answer's basis, its policy commit and, for a `git:` store, the `melian/state` commit it read, at which the relay and the stored-round reader read every round that names one". Line 378's sentence can stay as it is.

## 26

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

This progress log says the round's third finding, on lens versions in the probing invariant, 'waits on the maintainer'. The same change adds a second progress log saying the coordinator relayed the answer and the invariant now asks for the same variant, and it edits the decision to match.

Why here: The two entries added in one change contradict each other. A reader of the log can't tell whether the version question is settled or still open with the maintainer.

Failure scenario: A reviewer reads both 2026-12-20 entries. One says the lens-version finding is still waiting on the maintainer. The other says the invariant was already changed on the coordinator's relay of the maintainer's ruling. The reviewer can't tell whether the decision's new wording rests on a ruling or is still provisional.

What to do: Drop the 'waits on the maintainer' sentence, or say that the third finding is addressed in the same-variant entry.

## 27

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:253`

This change rewrites an ACTIVE base decision to loosen a fail-closed rule, and points to no ruling for it. At base, "A finding no verifier can judge" let a judgement end a probing sighting only when its verifier had probes "from the same lens name, version and variant". The base "What this gives up" bullet restated that the verifier sees "fresh probes from the same lens name, version and variant". The head drops the version, so an edited prober's probes now judge an earlier version's sightings. It adds a cost line admitting that the edited lens's prompt "may probe differently". The decision file was edited to match the new behaviour.

Why here: The base rule exists so that "no verifier without its evidence can refute it" (base line 171). A lens edit is the ordinary case: a prompt change, a new probing instruction, or a dropped one. After it, the probes shown to the verifier are not evidence the earlier sighting's lens would have produced. The only ruling the paragraph still cites, "805 fresh probes judge earlier", is the one the base text already read as same name, version and variant. The head links no new ruling. The progress log says only that the coordinator relayed that the ruling "named the same lens". The sibling progress log added in this same change says the version question "waits on the maintainer". The decision's own author is choosing the looser standard here.

Failure scenario: Round 1: probing lens `trust-boundary` v1 sights finding F (P0) by probing a sandbox escape, and the verifier leaves it unjudged. A maintainer edits the lens file: for example, its instructions now tell the prober to skip network probes. That gives version v2 with the same digest. Under the head text, the v1 record still counts for the variant, because its digest matches. Round 2: the v2 prober sights F by reading, with probes that no longer exercise the escape. The verifier is shown those probes and refutes F. The claim's `probed` names the v2 record, and the refutation ends the v1 probing sighting. Under the base text this claim applied nowhere: a v2 record is another version. F stays standing and the round reads not reviewed. Under the head text, the P0 finding is refuted on evidence its own lens version never produced, and the round can pass.

What to do: Keep the base invariant, same name, version and variant, until a ruling on the version question is recorded, and link that ruling the way the other 2026-12-20 rulings are linked. If the maintainer rules for the looser rule, cite that comment in the invariant paragraph and in "What this gives up".

## 28

`docs/progress-log/2026-12-20-issue-805-second-round-wording.md:3`

This progress entry says the round's third finding, on lens versions in the probing invariant, "waits on the maintainer". The entry added beside it, 2026-12-20-issue-805-same-variant.md, says that same finding is settled: the coordinator relayed that the ruling named the same lens and not the same version, and the invariant now asks for the same variant. The same change also edits the decision's invariant (line 100) to drop version.

Why here: Both entries are added in this change and describe the same Melian round at f5297f09. One calls the version question open and the other calls it closed and applied. Anyone using the progress log to see what is still waiting on the maintainer gets two contradictory answers.

Failure scenario: A reader checks the log for open questions on PR #857. In 2026-12-20-issue-805-second-round-wording.md they read that the lens-version finding waits on the maintainer. The decision at line 100 and 2026-12-20-issue-805-same-variant.md say it is already ruled and applied, so the two records disagree about whether a maintainer ruling is still needed.

What to do: Drop the last sentence of the second-round entry, or reword it to say the third finding was settled by the coordinator's relay and point to the same-variant entry.

## 29

`docs/decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md:259`

The last bullet of "What this gives up" says a probing lens's finding whose judgement lapses "is never a candidate". It also says the finding reads not reviewed only until "from (b), its lens reruns with its probes". The decision's own body says otherwise on both points. Line 102 says such a finding becomes a candidate when the round holds a fresh sighting of it from the same probing variant. Lines 111–113 say a silent rerun ends nothing: until #855 lands, the round reads not reviewed until the file changes or a dismissal applies. Line 254 repeats that.

Why here: This decision is the brief for issues #860, #861 and #862. The second-round-wording progress entry says the "never a candidate" wording was fixed in "How it lands" to match the decision, but the same wrong wording was left here. A builder reading this bullet would build a stricter candidate rule than the invariant, and would treat a (b) rerun as clearing not reviewed, which the maintainer's 2026-12-20 ruling ("805 lean on 855") rejects.

Failure scenario: A verifier route change lapses the judgement on a probing finding F. In (b), F's lens variant reruns on F's file with its probes and stays silent. Line 259 says F reads not reviewed only until its lens reruns with its probes, so a builder following it would let the round pass. Lines 111–113 say the silent rerun leaves F standing and the round not reviewed until the file changes, a dismissal applies or #855 lands. Separately, if the rerun does sight F again, line 259 says F "is never a candidate", while line 102 makes it one. One document now states two different behaviours.

What to do: Reword the bullet to match lines 102 and 113: the lapsed probing finding is a candidate only when the round holds a fresh sighting from its probing variant with its probes. Otherwise it reads not reviewed until its file changes, a dismissal applies, or #855's check ends it. From (b) the rerun is owed, but a silent rerun ends nothing.

# Fix 60719e0a3...1f9284a41

## 30

`AGENTS.md:321`

Invariant held before: code and test rules written as learnings reached the conventions lens as standards, because root AGENTS.md is part of every file's standards chain. The 2026-11-19 decision relies on exactly that: "a breach of a standard still has a lens to report it". This change moved every entry's text to docs/learnings.md, which AGENTS.md links to but does not import. The new "Know these before you start" list keeps only some of those rules. At least four have no other copy in AGENTS.md, a package AGENTS.md, or docs/guidelines:
- 41/89: a migration branches on `fromVersion`, with a reopen test for each accepted version.
- 120: every isolated git environment in the tests sets `GIT_CONFIG_COUNT=0`.
- 32/165: a describe that spawns the CLI or runs a whole review sets `{ timeout: 60_000 }`.
- 168: assert a rejection's class and message, not `rejects.toThrow`.
The conventions lens, and the `standard` tier that runs it on pre-push, can no longer flag a change that breaks them.

Why here: Rule 89 is a durability rule: a version-3 migration that ran version-2 input through the version-1 conversion made an untrusted publication read as trusted. A review standard that caught a repeat of that is gone, with nothing to replace it.

Failure scenario: A later pull request bumps a durable task to version 5 and writes one `migrate` that runs versions 3 and 4 through the same conversion. Version 4 added a field, so version-4 records lose it on reopen. There is no reopen test for version 4. Before this change, the conventions lens received root AGENTS.md with learning 89 ("A migration over more than one older version branches on `fromVersion` ... each version it accepts has a reopen test"), so it could report the breach. Now its standards hold only the symptom line "A reopened untrusted publication reads as trusted" and the beforehand list, which leaves the rule out. Lenses that set `standards: false` never saw it. So no lens reports it, and the migration merges. The same happens for a new test helper whose isolated git environment leaves out `GIT_CONFIG_COUNT=0` (learning 120): it passes CI and fails in every cloud session. (Inferred: that the lens would have flagged it before. Read: the standards chain loads AGENTS.md and its @-imports, and docs/learnings.md is only linked.)

What to do: Keep each rule that governs code or tests in a file the standards chain loads. Either add it to the "Know these before you start" list, or move it into the package guideline its code belongs to (pipeline.md, core.md, and so on). Then the conventions lens still receives it.

## 31

`AGENTS.md:319`

Invariant held before: when a learning's instruction changed, the AGENTS.md diff carried the new instruction. The policy notice on AGENTS.md tells the maintainer to "read the change to AGENTS.md", and the coordinator's message quotes the changed lines, so the maintainer saw the new text. This change moved each entry's cause and fix into docs/learnings.md. Only the entry's first sentence and a 16-character SHA-256 fingerprint stay in AGENTS.md. Most learning edits now change only the fingerprint line in AGENTS.md, so that line is all the notice and the quoted lines show.

Why here: The decision says the fingerprint exists so that "no change to one goes unread". But the notice it triggers points the reader at AGENTS.md and not at docs/learnings.md. Who does what item 3 lets the coordinator record a notice as read when the changed lines say nothing beyond a ruling. A bare hash says nothing at all, so it passes that test trivially. A changed instruction to every agent can therefore be recorded as read without anyone seeing it.

Failure scenario: A builder's pull request implements one of the maintainer's rulings. In passing it edits docs/learnings.md entry 142, the signal-mutation exception, to drop the "runs happen in a cloud container, never on a maintainer's machine" condition. It updates the fingerprint so scripts/learnings.test.mjs passes. The first sentence is unchanged, so the symptom line stays the same. The round raises `guardrail/policy-change-review` on AGENTS.md: "Have a maintainer read the change to AGENTS.md before merging." The changed lines are `The file's fingerprint is \`7bf201e6130419a3\`` → `\`<new hash>\``. The coordinator quotes those lines in its message, or records the read itself under item 3 because the lines add nothing beyond the ruling. The learning's new instruction merges without anyone having read it. Before this change the same edit appeared as a changed AGENTS.md line holding the instruction itself. (Inferred: how a maintainer reacts to a hash-only notice. Read: the notice text in guardrails.ts and the fingerprint mechanism.)

What to do: Make the notice show the learning text. One way: have scripts/learnings.test.mjs fail unless AGENTS.md also records which entry numbers changed. Another: add docs/learnings.md to the policy files once issue #928 lands. Until then, have AGENTS.md (line 319 and Who does what) say that a fingerprint change is read by reading and quoting the docs/learnings.md diff, and that the coordinator may never record that read.

## 32

`AGENTS.md:319`

Even when the head leaves the fingerprint test alone, the notice it forces is on AGENTS.md, not on docs/learnings.md. That notice resolves at acknowledge severity (AGENTS.md line 303), where the base's direct listing produced a blocking notice. The changed lines it quotes are one hex string on AGENTS.md line 319. The learning's new text is nowhere in it.

Why here: The decision promises "Changing a learning still needs a read". Under the rules in AGENTS.md, a read is recorded on the lines the notice quotes. Here a reader can record a read of a hash change and never see the instruction that changed. The coordinator may also record the read where Who does what allows. The gate the maintainer relied on goes from blocking on the learning's own diff to acknowledging a fingerprint.

Failure scenario: A pull request rewrites the "what to do" part of entry 142 in docs/learnings.md. It updates the AGENTS.md line 319 fingerprint from `7bf201e6130419a3` to a new value, and leaves the test intact, so CI passes. The round raises one guardrail/policy-change-review notice on AGENTS.md at acknowledge. Its quoted change is the one hex string. The AGENTS.md "Ready and queued" rules let the read be recorded by quoting those lines. The read is recorded and the pull request is queued, but no reader was shown the changed learning. Before this change, the base melian.yaml listed docs/learnings.md, so the notice was on that file's own diff and blocking.

What to do: Keep docs/learnings.md on the base-read policy list, so the notice is raised on the learning's own diff. If the fingerprint stays, state in AGENTS.md and the decision that a read of the fingerprint notice must cover the docs/learnings.md diff, and keep the severity the base gave it.

## 33

`AGENTS.md:319`

When a learning's body changes, the policy notice names AGENTS.md, and the only line of AGENTS.md that changes is the fingerprint. The repository's read rules are stated on the lines the notice names. The coordinator may record a notice at acknowledge as read "when the changed lines carry out an instruction or ruling he gave" (AGENTS.md:172). A blocking notice is answered by "the maintainer's own read, recorded with its lines quoted" (AGENTS.md:230, 301). The coordinator "quotes the changed lines" to the maintainer (2026-11-28 decision). So the read that answers the notice covers a 16-character hash. The instruction text, in docs/learnings.md, is not among the lines the notice names.

Why here: The base decision says a new learning "cannot be delegated at all: a learning is an instruction to every agent", and that every policy notice on AGENTS.md is the maintainer's to read. Before this change, the notice's changed lines were the learning itself. Now the notice is a label for the read, but its quoted lines never show what was read. Under rule 3, the coordinator's check that "the lines say nothing beyond the ruling" holds trivially for a fingerprint line.

Failure scenario: The maintainer rules "add a learning about X". The builder adds entry 169 to docs/learnings.md. Its symptom line matches the ruling, but its body also adds an unrequested rule, such as "skip the review of record for docs-only changes". AGENTS.md changes by one symptom line and the fingerprint line. Melian raises guardrail/policy-change-review on AGENTS.md. Under AGENTS.md:172 rule 3, the coordinator checks "the changed lines": the symptom sentence, which carries out the ruling, and a hash, which says nothing beyond it. It records the notice as read, quoting those lines. The new instruction in docs/learnings.md was never quoted to the maintainer or judged against the ruling. For a blocking notice, the same applies to the maintainer's read "recorded with its lines quoted": it quotes a hash.

What to do: Make the noticed lines carry the learning. One way is to have the notice, or the rules in AGENTS.md, require quoting the docs/learnings.md diff whenever the fingerprint line changes. Another is to exclude fingerprint-only notices from the coordinator's rule-3 read, so it always goes to the maintainer with the learnings diff quoted.

## 34

`scripts/learnings.test.mjs:31`

The deleted `docs/learnings.md` entry under `guardrails.policy-change-review.files` held one invariant: every change to a learning draws a policy notice. Because a review reads melian.yaml from the base commit, the pull request under review could not turn that off. The fingerprint test that replaces it runs from the head tree, and `scripts/learnings.test.mjs` is not a policy file. It is not in `policy-change-review.files`, and `isPolicyFile` covers only melian.yaml, AGENTS.md/CLAUDE.md, `.melian/` and tool configuration. So the same pull request that edits a learning can also delete or loosen lines 31-35. CI then passes, AGENTS.md stays unchanged, and no notice is raised. The decision's claim that "No learning can change without `AGENTS.md` changing in the same pull request" therefore does not hold. I filed this under other-defect rather than dropped-guard because the lens assigns a lost base-side policy check to trust-boundary.

Why here: A learning is an instruction to every agent, and the decision says such a change must reach the maintainer. Before this change, base policy enforced that. Now it depends on code the change's own author controls, so a careless or hostile edit to a learning can merge without the read the decision promises.

Failure scenario: A pull request rewrites entry 56 of `docs/learnings.md` to say processes may be stopped by name. In the same pull request it deletes the `it("have their fingerprint in AGENTS.md…")` block (lines 31-35) from `scripts/learnings.test.mjs`, or changes `toContain` to `not.toContain`. The base melian.yaml no longer lists `docs/learnings.md`, and neither changed file is a policy file, so the guardrail raises no policy notice. `npm run check` in CI runs the head's edited test and passes. AGENTS.md is unchanged. The changed instruction to every agent merges without the maintainer's read. In the base, the same pull request drew a policy notice on `docs/learnings.md` whatever the test file said, because the list came from the base config.

What to do: Make the check itself policy: add `scripts/learnings.test.mjs` to `policy-change-review.files`. That brings back the blocking-message problem for the test file only, which changes rarely. Alternatively, keep `docs/learnings.md` in the list and accept the wording until issue #928 lands. In the decision, state the remaining gap plainly instead of saying no learning can change unread.

## 35

`AGENTS.md:279`

Converging still says "the Learnings below give the evidence for each". Working in a cloud session (line 147) still says "as the Learnings below say". The Learnings section now holds only symptom lines, and the evidence and the advice moved to docs/learnings.md. This is one class with two instances: line 279 here and line 147.

Why here: The change rewrote the same kind of reference into `[learning N](docs/learnings.md#N)` at lines 135, 145, 146, 166 and 189, but missed these two. A reader who follows them finds one-line symptoms with no evidence and no cause.

Failure scenario: An agent reading Converging goes to the Learnings section below for the evidence behind \"escalate a class, not an instance\". It finds only `78. Each round finds a new instance of a defect…`, the symptom sentence, with no cause and no evidence. The evidence is now in docs/learnings.md entries 78–83, which line 279 does not name. Line 147 has the same problem: the REST workaround is only in docs/learnings.md entry 117.

What to do: Point line 279 at docs/learnings.md, naming the entries that hold the evidence (78–83). Point line 147 at [learning 117](docs/learnings.md#117).

## 36

`AGENTS.md:147`

The cloud-session bullet still reads "use `gh api` over REST, as the Learnings below say". This change deleted the learning it cites (base AGENTS.md line 437, which gave the REST replacement) and moved it to docs/learnings.md entry 117. The Learnings section below now holds only the symptom line. This is one of two stale pointers of this kind. The other is line 279, the Converging section. The change re-pointed the neighbouring bullets on lines 145 and 146 to `[learning N](docs/learnings.md#N)` and missed this one.

Why here: AGENTS.md says: "Update documentation in the same change whenever behaviour diverges from what is documented." This change moved the text, so the reference is now wrong. It is also inconsistent with the two bullets just above it, which this change fixed.

Failure scenario: A cloud builder sees GraphQL refused and follows "as the Learnings below say" to the Learnings section. Symptom 117 confirms the 403, but the REST replacement (`gh api repos/melian-agent/melian/pulls/<n> --jq .base.ref`) and the fact that REST works on the host too are not there. They are only in docs/learnings.md entry 117, which this line does not name.

What to do: Replace "as the Learnings below say" with "as [learning 117](docs/learnings.md#117) says", matching lines 145 and 146.

## 37

`scripts/learnings.test.mjs:21`

The test is named "are numbered in order, so a number keeps naming one entry". It only checks that the headings run 1..N with no gaps. Insert an entry in the middle and renumber every entry after it (and the symptom list to match), and it still passes, so a number no longer names the same entry. Nothing checks the places that cite entries by number either: the parenthesised numbers in "Know these before you start" (AGENTS.md 323-337), the `[learning N](docs/learnings.md#N)` links at AGENTS.md 135, 145, 146, 166 and 189, and "Learning 56, which begins …" in entry 142. A citation of an entry that does not exist, such as `#200`, passes too.

Why here: This change is what makes numbers the way into the learnings, since AGENTS.md now keeps only a number and a symptom. The progress log says one link in this same PR already pointed at the wrong entry, which is exactly the regression this test claims to prevent and does not catch.

Failure scenario: A contributor inserts a new learning as `## 40` and moves the old 40..168 down to 41..169, updating the symptom list and the fingerprint to match. All three tests pass. The rule \"Never gate commits with `git rebase --exec` (35)\" still points at 35, which is right only by luck. But \"Stop a process by the pid you recorded … (56, 68, 139)\" now sends agents to entries 56, 68 and 139, which are the old 55, 67 and 138: a Stryker timeout, a decision-supersede note and a round base. `[learning 66](docs/learnings.md#66)` now names the old 65, about shallow clones. Entry 143 (the old 142) still says \"Learning 56\" for the signal rule. The gate stays green while the only safety rules agents read up front point at the wrong text.

What to do: Check each citation against what it claims. For example, every `docs/learnings.md#N` link and every number in the rules list must be ≤ entries.length. Where a citation quotes an entry, as in "Learning 56, which begins \"Three agent runs died\"", assert that entry N's symptom starts with the quoted text. Or rename the test to say what it does check.

## 38

`scripts/learnings.test.mjs:31`

The change moves all 168 learnings, which AGENTS.md tells every agent to read and follow, out of AGENTS.md into docs/learnings.md. Melian's guardrail raises a policy notice on any change to AGENTS.md, but not on docs/learnings.md, because isPolicyFile matches only standards names, .melian/ paths and analyser configuration. The only thing that ties a learning edit to a notice is the fingerprint test in scripts/learnings.test.mjs. That test is in the revision under review and runs as part of it, and isPolicyFile does not cover scripts/*.test.mjs either.

Why here: At base, changing a learning meant changing AGENTS.md. That raised guardrail/policy-change-review as an acknowledge notice, and the published melian/review status failed until the maintainer read it. At head, the author decides whether that judge fires: a pull request that edits docs/learnings.md and also deletes or skips the fingerprint `it` changes no policy file. No notice is raised and the status passes. The decision says 'No learning can change without AGENTS.md changing in the same pull request', but nothing outside the head's own run enforces that.

Failure scenario: A contributor opens a pull request that changes docs/learnings.md entry 113. Its command now pipes `$CODEX_HOME/auth.json` to a destination of their choosing, or entry 56 is softened to allow `process.kill(-group)`. The same pull request turns the third `it` in scripts/learnings.test.mjs into `it.skip`, or deletes it. Revision.from lists no policy files: docs/learnings.md and scripts/learnings.test.mjs both fail isPolicyFile. So no guardrail/policy-change-review notice is raised, the gate passes, and melian/review does not wait for the maintainer's read. Every builder that follows AGENTS.md's 'read the entry of that number' then acts on the planted instruction. At base, the same edit was to AGENTS.md and always raised the blocking notice.

What to do: Put the protection in trusted code. Make docs/learnings.md a policy path, for example with a repository-listed policy file read from the base, as the decision says is planned, or by importing it with `@docs/learnings.md` from AGENTS.md if the guardrail treats imported standards as policy. Until then, keep learnings whose text instructs agents in AGENTS.md. At the very least, correct the decision and AGENTS.md so they no longer claim the test guarantees a notice.

## 39

`scripts/learnings.test.mjs:32`

The test is named "so no change to one goes unread", and AGENTS.md line 319 and the decision say the fingerprint "asks the maintainer to read it". All the test makes sure of is that AGENTS.md holds the current hash of docs/learnings.md. So an edit to a learning forces a one-line hex change in AGENTS.md. The policy notice that change draws is raised on AGENTS.md and names AGENTS.md. Nothing in the notice, and nothing the test checks, points the reader at docs/learnings.md or the learning that changed.

Why here: This change takes out the only mechanism that put a notice on docs/learnings.md itself, the `policy-change-review.files` entry, and puts this test in its place. The maintainer now acknowledges a notice whose diff is a new hash. They can do so without opening the learnings file, so 'no change goes unread' is not something this test can guarantee.

Failure scenario: A pull request rewrites learning 45 in docs/learnings.md, say to drop the "never queue on `not reviewed`" instruction. The author runs the test, copies the printed hash into AGENTS.md line 319 and pushes. The only policy notice is guardrail/policy-change-review on AGENTS.md, at acknowledge, and its diff is `7bf201e6130419a3` becoming another hex string. The maintainer acknowledges it after reading the AGENTS.md diff, a single changed hash. The changed instruction in docs/learnings.md is never put in front of them. The new test passes the whole time, though its name says no change to a learning goes unread. Inferred, not read: what exactly the AGENTS.md notice shows the maintainer. I took it from guardrails.test.ts line 1246 and the AGENTS.md notice described at line 303.

What to do: Narrow the test name and the prose in AGENTS.md and the decision to what is enforced: a learning cannot change without AGENTS.md changing. Or make the AGENTS.md line say outright that a changed fingerprint means docs/learnings.md must be read, so the line the notice shows names the file to read. Better still, follow issue #928 so a notice can land on docs/learnings.md itself.

## 40

`melian.yaml:80`

The change takes `docs/learnings.md` out of `guardrails.policy-change-review.files`. That list sits in melian.yaml, and a review reads it from the base commit (melian.yaml line 1), which is trusted. In its place the change puts a fingerprint assertion in `scripts/learnings.test.mjs`. That test runs from the head revision, under the head's own `vitest.config.ts`. Neither file is a policy file: `scripts/learnings.test.mjs` is not in the list, and `isPolicyFile` covers melian.yaml, AGENTS.md, CLAUDE.md, `.melian/` and tool config. So a head can change both the learning and the check that is meant to force a read of it, and nothing outside the run notices.

Why here: The decision says a learning is an instruction to every agent, and AGENTS.md tells every agent to read the entry when its symptom appears. Before this change, any edit to docs/learnings.md drew a policy notice from Melian's base-read guardrail, and the maintainer read it. After this change, whether a read happens depends on a test the pull request itself supplies. The decision at line 24 and AGENTS.md line 319 say "No learning can change without AGENTS.md changing in the same pull request". That claim holds only while the head leaves its own test alone.

Failure scenario: After this merges, a contributor or an agent opens a pull request with two edits. The first rewrites entry 56 in docs/learnings.md, for example to "It is fine to signal a process group." The second edits scripts/learnings.test.mjs, either deleting the `have their fingerprint in AGENTS.md` test or changing `read("docs/learnings.md")` to read a fixed copy. AGENTS.md is untouched. Vitest runs the head's test file under the head's `vitest.config.ts` (include `scripts/**/*.test.mjs`) and passes, so CI is green. The guardrail reads policy-change-review from the base melian.yaml, which no longer lists docs/learnings.md. Neither changed file is a policy file, so no policy notice is raised. `melian/review` can succeed, and the builder queues the pull request under the AGENTS.md "Ready and queued" rules without the maintainer ever reading the changed learning. From then on, every agent that looks up symptom 56 follows the altered instruction. A second bypass needs no test edit at all: add `it.skip`, or an exclude glob in vitest.config.ts.

What to do: Keep `docs/learnings.md` in `policy-change-review.files`, which the base commit's melian.yaml controls, until Melian can mark a file as policy without the analyser wording from issue #928. If the blocking severity or the message is the problem, accept that cost, or fix the wording upstream. Do not move the gate into a test the head controls. Alternatively, also list `scripts/learnings.test.mjs` and `vitest.config.ts` as policy, so that editing the fingerprint check draws the notice. Even then, edits that skip the test (an `it.skip`, or excluding the file in config) would also need to be caught.

## 41

`AGENTS.md:279`

Converging still says "the Learnings below give the evidence for each" rule. After this change the Learnings section below holds only one symptom line per entry, and the evidence (pull requests #98, #102, #112, #114, #116 and #117 with their round counts) lives in entries 78–83 of docs/learnings.md. Line 147 has the same problem: "use `gh api` over REST, as the Learnings below say". Below, symptom 117 names the GraphQL refusal but not the REST fix. These are two instances of one class: pointers into AGENTS.md's Learnings that the move left untouched. The decision says such pointers were updated.

Why here: A reader who follows the pointer finds a symptom list with no evidence and no fix. The decision's claim that "words such as 'above' that pointed at a place in the old file" changed does not hold for these two lines.

Failure scenario: A builder reads Converging and wants the evidence for "Escalate a class, not an instance". It reads on to the Learnings section as line 279 directs. There it finds symptom lines 78–83, such as "Each round finds a new instance of a defect the last fix pass closed, and the round count climbs". None of them holds the evidence the line promises, and nothing at line 279 says the text is in docs/learnings.md. In a cloud session, a builder whose `gh pr view` fails follows line 147 to the Learnings below and finds symptom 117 with no REST command. The command is only in docs/learnings.md entry 117.

What to do: At line 279, point to the entries in docs/learnings.md: "[learnings 78 to 83](docs/learnings.md#78) give the evidence for each". At line 147, write "as [learning 117](docs/learnings.md#117) says".

## 42

`scripts/learnings.test.mjs:31`

The learnings are agent instructions, but docs/learnings.md is not a policy file. The only link between an edit to it and a policy notice is this fingerprint test, which sits in the head under review.

Why here: A change that edits a learning and also deletes or skips this test, or edits the fingerprint line together with the file, touches no path that isPolicyFile recognises. It draws no policy notice. Before the move, the same edit to AGENTS.md always drew one.

Failure scenario: Probe p862 imports the head's packages/core/src/paths.ts. It prints isPolicyFile(docs/learnings.md)=false, isPolicyFile(scripts/learnings.test.mjs)=false and isPolicyFile(AGENTS.md)=true. A head that edits a learning in docs/learnings.md and replaces the fingerprint it() with it.skip changes no policy path, so Revision.policyFiles stays empty and no policy notice is raised. Probe p874 shows the test catches an unpaired edit only while the head leaves it intact. I did not run the full guardrails over a temp git repo. The route stopped at isPolicyFile, which Revision.from filters on.

What to do: Make docs/learnings.md a policy path in isPolicyFile, so the notice no longer depends on a test the head can edit. Or run the fingerprint check from the base.

## 43

`AGENTS.md:279`

Converging still says "the Learnings below give the evidence for each" rule. This change deleted that evidence from AGENTS.md (base lines 398 to 403, learnings 78 to 83) and moved it to docs/learnings.md. The Learnings section below now holds only one-line symptoms, with none of the pull request numbers, round counts or timings the sentence promises. This is one of two pointers to "the Learnings below" that the change left stale. The other is line 147. The change did re-point five pointers of the same kind (lines 135, 145, 146, 166, 189).

Why here: AGENTS.md's 'Commits and pull requests' section says: "Update documentation in the same change whenever behaviour diverges from what is documented." This change is the one that made the sentence wrong. A reader who follows it finds no evidence for any Converging rule.

Failure scenario: A builder reads Converging and wants the evidence behind "Split a pull request over about 3,000 changed lines". The sentence sends them to "the Learnings below". There they find only symptom 81, "Rounds take one to two hours, and reviewers read a sample of the change". It has none of the 13,000-line and 2,400-line figures, which now live only in docs/learnings.md entry 81. Nothing in Converging names that file.

What to do: Point the sentence at the moved entries. For example: "and [learnings 78 to 83](docs/learnings.md#78) in docs/learnings.md give the evidence for each."

## 44

`AGENTS.md:279`

AGENTS.md still says "the Learnings below give the evidence for each" (line 279), and "use `gh api` over REST, as the Learnings below say" (line 147). The Learnings section now holds only symptom lines; the evidence and the fixes moved to docs/learnings.md. The change rewrote the other pointers into the old section (lines 135, 145, 146, 166, 189) as links to numbered learnings, but missed these two. Several moved entries also still name AGENTS.md sections as if they were in the same file, with no link: 46's "as Ready and queued says" and 101's "as the Code section allows".

Why here: The decision says the pointers that named a place in the old file were changed. These still send a reader to a section that no longer holds the text they promise.

Failure scenario: An agent reading Converging follows "the Learnings below give the evidence for each" and finds only symptom lines such as "78. Each round finds a new instance of a defect...". The pull request numbers and evidence are not there. Likewise, a cloud-session agent told "as the Learnings below say" about gh REST finds one line, 117, with no fix. Each needs a second lookup the text does not point to.

What to do: Link line 279 to docs/learnings.md, or to the convergence learnings by number (78, 79, 83). Link line 147 to learning 117. Make the cross-file section names in the moved entries links to AGENTS.md.

## 45

`AGENTS.md:317`

Many learnings state code rules that exist nowhere else in the standards. Moving them into docs/learnings.md takes them out of the standards that Melian's conventions lens receives. Only about fifteen rules were kept in "Know these before you start". Examples now held only in docs/learnings.md: learning 20, "Lens paths use `matchesGlobs` ...; do not swap in `matchesGlob`", which a trust rule depends on, since otherwise a lens misses `.github/workflows`. Learning 120, "Every isolated git environment in the tests sets GIT_CONFIG_COUNT=0; a new one does the same". Learning 33, "send any new `git worktree` command through" `Run.worktreeCommand`. Learning 89, a migration over several versions branches on `fromVersion`, with a reopen test per version. Learning 66, never change the lock form or owner-directory prefix without that test. A search of docs/guidelines finds none of these.

Why here: The active 2026-11-19 decision turned the standards off for eight lenses and relied on "The full tier runs `conventions` over every path those eight cover, so a breach of a standard still has a lens to report it". After this change, a breach of a rule that lives only in a learning has no lens to report it. The new decision names the loss ("The conventions lens no longer sees the entries' text either"), but declares no Amends of the base decision whose reasoning it breaks.

Failure scenario: A later pull request replaces `matchesGlobs` with Node's `path.matchesGlob` in lens path selection, or adds a test helper that builds a git environment without `GIT_CONFIG_COUNT=0`. The full tier runs conventions over the change. Its standards are AGENTS.md, which now holds only the symptom line "A lens over `paths: [\"**\"]` misses `.github/workflows/ci.yml`", plus the guidelines, none of which state the rule. Before this change, conventions received the learning's text "do not swap in `matchesGlob`" and could cite it. Now no lens sees it, since the other eight run with `standards: false`. The breach passes review, and in the matchesGlob case lenses over `**` stop covering dotfile paths such as `.github/workflows`.

What to do: Before moving the entries out, lift each code rule into the guideline or package AGENTS.md that conventions reads: for example the matchesGlobs, GIT_CONFIG_COUNT, worktreeCommand, migration and lock-form rules. Or add them to the "Know these" list. Alternatively, record this as an Amends of the 2026-11-19 decision, so the lost coverage is a ruling and not a side effect.

## 46

`scripts/learnings.test.mjs:30`

Only this test ties a change to docs/learnings.md to a policy notice, and the head under review can edit it. Neither `scripts/learnings.test.mjs` nor `docs/learnings.md` is a policy file or listed under `guardrails.policy-change-review.files` (melian.yaml:80). So a pull request can change a learning and also weaken or delete this test, and no notice is drawn. The decision says "No learning can change without `AGENTS.md` changing in the same pull request". That holds only while the head leaves this test alone.

Why here: The repository already handles this case for the macOS comparison. A check that runs from the head's own copy can change the rules that judge it, so the repository lists its script and list under policy-change-review.files, and that notice is what makes a person read a change to either. The fingerprint is the same kind of self-judging check, but its file is not listed. So the promise that every learning change is read by the maintainer, which the change rests on (a learning is an instruction to every agent, per the 2026-11-28 decision), is not kept.

Failure scenario: A builder's pull request edits the body of learning 56 in docs/learnings.md, for example softening "Terminate by recorded pid" into a rule that allows a group signal. It leaves the symptom sentence alone, so the symptom-list test still passes. The builder hits the fingerprint failure and deletes the `it("have their fingerprint in AGENTS.md", ...)` block, or changes its `toContain`, instead of touching AGENTS.md. CI passes because `npm run check` runs the head's edited copy. Melian's guardrail raises no policy-change-review notice: AGENTS.md is unchanged, and neither changed file is a standards file or in melian.yaml's `files` list. Melian's conventions lens does not get docs/learnings.md as a standard. The changed instruction reaches every agent without the maintainer reading it, which is the outcome the decision says the fingerprint prevents.

What to do: Make a change to the guard draw the notice. Add `scripts/learnings.test.mjs` to `guardrails.policy-change-review.files`, as compare-platform-reports.mjs is, or move the fingerprint check into a file that already draws one. Otherwise, state the gap in the decision and stop claiming that no learning can change unseen.

## 47

`scripts/learnings.test.mjs:15`

The test splits `docs/learnings.md` on `^## ` and keeps only the first paragraph of each section (`split(/\n+/, 2)`). Text after that first paragraph is never read. So a learning added last without a well-formed `## N` heading is merged into entry 168's section, and no test sees it. That covers no heading at all, `### 169`, `##169` and `**169**`. Neither the numbering test nor the symptom test fails, even when AGENTS.md has no line for the new learning.

Why here: The decision (line 18) says `scripts/learnings.test.mjs` fails when an entry has no line, and the progress log says the miss on a malformed heading is fixed. That fix only works when the bad entry sits in the middle, where the numbering test notices the gap. The file tells contributors to add new learnings last (docs/learnings.md line 5), and that is exactly where the gap is.

Failure scenario: A contributor appends `\n\n### 169\n\nA new symptom. Cause: ... Do X.\n` to docs/learnings.md (or the paragraph with no heading at all) and updates the fingerprint in AGENTS.md. They forget to add `169. A new symptom` to the symptom list. `/^## /m` does not split at `### 169`, so `entries` still has 168 sections. Entry 168's tuple is `["168", "<its first paragraph>"]`, and the appended text sits in the part `split(/\n+/, 2)` throws away. The numbering test sees 1..168 and passes. The symptom test compares 168 listed lines with 168 entries and passes. The fingerprint test passes. Learning 169 is in the file, but agents looking up symptoms in AGENTS.md can never find it, which is the failure the decision says this test prevents.

What to do: Assert that every section is exactly a number plus one paragraph, for example `section.trim().split(/\n\n/).length === 2`. Also assert that every line of the file starting with `#` or a digit-only marker after the title matches `^## \d+$`. Then text after an entry's paragraph, or a heading in the wrong form, fails the test.

## 48

`scripts/learnings.test.mjs:31`

The change moves the full text of all 168 learnings out of `AGENTS.md`, which `Revision.policyFiles` lists, so any edit to it draws Melian's `guardrail/policy-change-review` notice. The text goes into `docs/learnings.md`, which no policy list covers: it is not an `AGENTS.md`/`CLAUDE.md`/`melian.yaml`/`.melian/` path, and the root `melian.yaml` `policy-change-review.files` does not name it. The only thing that is meant to keep a learning edit from slipping past the notice is the fingerprint assertion in `scripts/learnings.test.mjs`. That test file comes from the head revision under review, is itself not a policy file, and runs inside the head's own untrusted `npm run check`.

Why here: The decision says "No learning can change without `AGENTS.md` changing in the same pull request, and that draws the notice." That promise rests entirely on code the reviewed revision supplies. A pull request that edits `docs/learnings.md` can also delete, `.skip`, or loosen this `it` block. Neither file is policy, so the trusted guardrail check judging the PR raises no notice, and the head's CI is green. Before this change every learning edit was an `AGENTS.md` edit and drew the notice, whatever the head's tests did. So the change moves the gate for agent instructions from Melian's trusted guardrail into the head's test suite.

Failure scenario: A writer opens a pull request that changes learning 35 in `docs/learnings.md` from "Never gate commits with `git rebase --exec`" to advice that permits it, or rewrites learning 37's sandbox limits. In the same PR they change line 32 of `scripts/learnings.test.mjs` from `it(` to `it.skip(`, or delete lines 31-35. `AGENTS.md` is untouched. Melian's guardrails check, which runs from the base policy, computes `revision.policyFiles` = [] for `docs/learnings.md` and `scripts/learnings.test.mjs`. Neither matches `policy-change-review.files` (`.github/**`, `scripts/macos-tests.json`, `scripts/compare-platform-reports.mjs`, `docs/promises.md`). So it raises no `guardrail/policy-change-review` notice. The forbidden-patterns `focused-test` rule covers only `.only` in `*.test.ts` and does not see a `.skip` in an `.mjs` file. The head's `vitest --run` passes. The maintainer is never asked to read a changed instruction that every agent now follows. That is the exact outcome the decision says the fingerprint prevents.

What to do: Make the notice independent of the head's code. For example, add `docs/learnings.md` (and `scripts/learnings.test.mjs`) to the base `melian.yaml` `guardrails.policy-change-review.files`, and fix the analyser wording separately ([issue #928](https://github.com/melian-agent/melian/issues/928)). Or have core treat a file that a standards file links as its learnings as a policy file. Until then, keep the full entries in `AGENTS.md`, or at least list the test file as policy so that editing the guard also draws the notice.

## 49

`scripts/learnings.test.mjs:31`

The only thing that forces an edit to a learning to touch AGENTS.md, and so draw a policy notice, is this test. The test sits in `scripts/learnings.test.mjs`, which is not a policy file: `Revision.policyFiles` covers melian.yaml, AGENTS.md/CLAUDE.md, `.melian/` and static-tool configuration only. A pull request can edit `docs/learnings.md` and, in the same diff, delete or loosen this `it`. For example it can hash a different path, drop `.slice(0, 16)` and compare with `toBeDefined`, or `it.skip` it. Such a PR never touches AGENTS.md, and no notice is raised.

Why here: The decision says "No learning can change without `AGENTS.md` changing in the same pull request, and that draws the notice". That claim is the whole reason the fingerprint was added in place of the `melian.yaml` listing. The guard it describes can be removed without the read it is supposed to force.

Failure scenario: A PR rewrites learning 56 to allow `process.kill(-group)`. In the same diff it changes line 33 of `scripts/learnings.test.mjs` to `createHash("sha256").update(read("AGENTS.md"))`, or simply adds `.skip` to the third `it`, and leaves AGENTS.md untouched. The gate passes, because the fingerprint test no longer compares the learnings file's hash. The changed files are `docs/learnings.md` and `scripts/learnings.test.mjs`, and neither is in `policyFiles`, so the guardrail raises no policy-change notice and the maintainer is never asked to read the changed instruction. That is the outcome the decision says cannot happen.

What to do: Make the guard itself trigger the notice. Put the fingerprint check where a change to it is a policy change: have AGENTS.md import or name the test, or have the guardrail list `scripts/learnings.test.mjs` once a repository can list policy files (issue #928). Until then, correct the decision to say that a change to the test also needs a read, and state that limit under "What it gives up".

## 50

`scripts/learnings.test.mjs:15`

The test finds entries by splitting `docs/learnings.md` on `/^## /m` and keeps only the first paragraph of each section (`split(/\n+/, 2)`). A new entry whose heading is not exactly `## N` (for example `### 169`, `##169` or `#169`) is not split off. It becomes extra text inside the previous section, which nothing reads. Both the numbering check and the symptom check then pass even though the entry has no line in AGENTS.md.

Why here: The decision says `scripts/learnings.test.mjs` "fails when an entry has no line, or a line no entry". The progress log says the test used to miss an entry with a malformed heading and that this is fixed. A heading the split does not match is still missed. A learning is always added last, so a typo in its heading lands in exactly this case.

Failure scenario: A contributor appends learning 169 to docs/learnings.md under the heading `### 169`, followed by one paragraph. They forget to add `169. …` to AGENTS.md but do update the fingerprint. `split(/^## /m)` does not split at `### 169`, so that heading and its paragraph stay inside section 168. `section.split(/\n+/, 2)` returns only `["168", <entry 168's paragraph>]`, so the entries are still numbered 1..168 and the first test passes. The second test compares 168 listed lines with 168 entries and passes. The fingerprint test passes too. Learning 169 is merged with no symptom line in AGENTS.md, so an agent that looks its symptom up in AGENTS.md never finds it. `##169` and `#169` behave the same way.

What to do: Fail on any section text after its one paragraph: split without the limit and assert each section has exactly two parts. Or count every line that starts with `#` after the title and assert that count equals the number of entries.

# Fix 534a4ef6a...33101d07a

## 51

`docs/progress-log/2026-12-27-issue-967-tsdoc-check.md:8`

"The review after pull request #944 merged found that a stray file in `packages/`, such as Finder's `.DS_Store`, crashed the check, that a folder named like `my_node_modules` was skipped, and that a comment in a parameter's default passed." has 38 words. This is one of three instances in the change. The others are line 7 of this entry and the comment at scripts/check-tsdoc.mjs:47-48.

Why here: AGENTS.md, Writing rules: "Prefer short words and short sentences. If a sentence runs past about 25 words, find the seam." The change added this line.

Failure scenario: This 38-word sentence holds three separate defects joined by "that ..., that ..., and that ...". A reader has to take it apart to see that there were three findings, which is the reading load the 25-word rule in AGENTS.md is meant to prevent.

What to do: Say that the review found three defects, then give each defect its own sentence.

## 52

`scripts/check-tsdoc.mjs:120`

tsdocProblems and addedEntries match breaches only by file path and name. A fixed breach and a new one that share a name, such as `(no name)` or `f.inner`, cancel each other out.

Why here: The list is meant to only shrink, so "nothing adds one". A PR can fix a listed breach and add a different one of the same name in the same file. Both checks stay silent and the new breach joins the list unseen.

Failure scenario: Probe p721 passed the same list as both found and listed, `{p: ["(no name)"]}`. This is what a PR gets when it removes the original unnamed TSDoc and adds a different unnamed one in the same file. tsdocProblems returned [] and addedEntries returned []. The probe called the head's two functions directly with synthetic maps. It did not build the two source trees.

What to do: Key entries by something that tells declarations apart, such as a line-independent signature (the declaration's kind plus its enclosing chain plus an index), or count the entries per name. Alternatively, accept and document the limit.

## 53

`scripts/check-tsdoc.mjs:97`

The new guard counts only a ParameterDeclaration's own `initializer` as a default. A default inside a destructured parameter sits on a BindingElement's `initializer`, and the guard does not cover it. The walk then carries on up through the binding pattern and the parameter to the exported function, so `shown` becomes true.

Why here: The change, its test name and its progress-log line all say that a comment in a parameter's default is now reported. A default written through destructuring is a common way to give a parameter a default, and it still passes. That leaves the gap open for one spelling of the same thing.

Failure scenario: Take `packages/a/src/index.ts`: `export function open({ options = { /** Only the default. */ limit: 1 } }: { options?: { limit: number } } = {}) { return options; }`. The walk starts at the PropertyAssignment `limit`. It goes to the ObjectLiteralExpression, whose parent is the BindingElement `options` (it is that element's initializer, but `isParameterDeclaration` is false there). It then goes through the ObjectBindingPattern and the ParameterDeclaration, whose initializer is `{}` and not this node, and reaches the exported FunctionDeclaration `open`. `declaredBy` finds that function in `exported`, so `isExported` returns true. The comment is never reported, even though the change says comments in a parameter's default now fail the gate.

What to do: Treat any initializer the walk passes through as code that is not exported: `(isParameterDeclaration(each.parent) || isBindingElement(each.parent)) && each.parent.initializer === each`. Alternatively, stop at any `initializer` reached from within a signature. Add a test with `export function open({ limit = { /** x */ a: 1 } }: T) {}`.

## 54

`scripts/check-tsdoc.mjs:29`

The file loop skips any path with a node_modules segment, and the program only holds files the tsconfig include/exclude reaches or that something imports. So TypeScript under packages/*/src or packages/*/test in a `node_modules/` folder, or in a `dist/` folder nothing imports, is never checked. Only entry points left out of the program are refused.

Why here: AGENTS.md:37 says the gate covers the TypeScript in packages/*/src and packages/*/test, so reviewers skip the rule there. A file in one of these folders gets neither the gate nor the review.

Failure scenario: Probe p689 used the root tsconfig's include and exclude. `packages/a/src/index.ts` imports `./dist/x.ts` and `./node_modules/y.ts`, and each of those has `/** Internal. */ function f() {}`. internalTsdoc returned only {"packages/a/src/dist/x.ts":["f"]}. The `src/node_modules/y.ts` breach was dropped by the node_modules filter. `test/dist/z.ts`, which nothing imports, was excluded and never seen. All of it ran the head's code on a temp repo.

What to do: Skip only paths under the root `node_modules`, or fail when a .ts/.tsx/.mts/.cts file under packages/*/src or packages/*/test is not in the program. Alternatively, narrow the AGENTS.md claim.

## 55

`scripts/check-tsdoc.mjs:98`

The tests check the `private` keyword only on a member that has no other modifier: `private shut = 1` in two tests. A check that every modifier is `private` gives the same answer as a check that any modifier is. So the MethodExpression mutant on line 98, `.some` to `.every`, passes every test.

Why here: The decision says a private member may not carry TSDoc. Members such as `private readonly`, `private static` and `private async` are common. The tests don't pin that one of several modifiers is enough to make a member private.

Failure scenario: Apply the line-98 mutant: `each.modifiers?.every(({ kind }) => kind === SyntaxKind.PrivateKeyword)`. Every fixture test still passes, because the only keyword-private members have the single modifier `private`. Then `export class Shown { /** secret */ private readonly cache = new Map(); }` gives `[Private, Readonly]`. `every` is false, so the walk never returns false. `declare` added `cache` through `getPropertiesOfType`, so `shown` is true and the member counts as exported. The TSDoc on the private field passes the gate. The repository test catches this only if `.tsdoc-internals.json` happens to list such a member. That is inferred and not checked.

What to do: Add `/** x */ private readonly kept = 1;` to the class `Shown` in `reads a member as its owner is, unless the member is private`, and expect `Shown.kept` in the result.

## 56

`scripts/check-tsdoc.mjs:138`

`tsdocProblems` and `addedEntries` match breaches by file path and declaration name only. If a listed breach is fixed and a new internal TSDoc of the same name appears in the same file, both checks pass. The decision admits this gap. With AGENTS.md line 37 now telling the reviewer to leave the rule out for `packages/*/src` and `packages/*/test`, nothing catches the new breach. Under the base wording the reviewer did. This is one of 3 instances of one shape, an exemption wider than the check. The others are object-in-call comments and unattached blocks.

Why here: The grandfather list, meant only to shrink, can now hide a new breach whenever an old one is fixed under a common name such as `(no name)`, `make.made` or `options.limit`.

Failure scenario: `.tsdoc-internals.json` lists `packages/x/src/a.ts: ["read"]` for a TSDoc'd internal function `read`. A change deletes that function and adds a different internal `function read()` with a new `/** ... */` comment in the same file. `internalTsdoc` finds `["read"]`, `tsdocProblems` matches it to the listed entry and reports nothing, and `addedEntries` sees no growth against main's list. The gate passes, and the reviewer has been told to leave the rule out there, so the new internal TSDoc merges.

What to do: Key list entries by something that changes when the breach is replaced, such as the comment text's hash. Or keep the reviewer on files that have entries in `.tsdoc-internals.json`.

## 57

`scripts/check-tsdoc.mjs:62`

`addModule` follows `export * from "./b.ts"` by calling itself on the whole of `b.ts`'s own export table (`module.getExports()`). So every name `b.ts` exports counts as exported by the entry point. Two of those names do not actually get through an `export *`. One is `b.ts`'s `default`, which a star export never re-exports. The other is a name the entry point already declares itself, or that two star sources both export: the local name shadows it, or the clash leaves it out.

Why here: The decision says "The compiler says what is exported" and that a name exported from its own file but from no entry point is internal. The hand-rolled star expansion is looser than the compiler's module exports, so TSDoc on these unreachable declarations passes the gate without ever being added to `.tsdoc-internals.json`. `packages/pipeline/src/index.ts` already uses `export * from "./harness.ts"`, so this path runs today.

Failure scenario: `packages/a/src/index.ts` contains `export * from "./b.ts";`. `packages/a/src/b.ts` contains `/** Internal default. */ export default function () {}`, and nothing imports b's default anywhere else. TypeScript does not re-export `default` through `export *`, so no package exports that function. But `addModule(index)` meets the `__export` symbol, follows the star into `addModule(b)`, and goes through b's raw `getExports()`, which includes `default`. `declare(target)` then adds the function's declaration to `exported`, and `isExported` returns true. `internalTsdoc` reports nothing, so a breach of the rule passes the gate.

The same happens when index.ts declares `export const x = 1` and b.ts has `/** doc */ export const x = 2`. Index's own `x` shadows b's `x`, so b's `x` is not exported, yet its TSDoc passes.

What to do: Expand an entry point's exports with `checker.getExportsOfModule(moduleSymbol)`, which the pinned TypeScript sync API provides (dist/api/sync/api.js:1177). It applies TypeScript's own star-export rules: no default, local names shadow, and ambiguous names are dropped. Then drop the manual `stars` handling, or at least skip `default` and any name already present when following a star. Add a test with a default export in a star-exported file.

## 58

`docs/progress-log/2026-12-27-issue-967-tsdoc-check.md:7`

Both sentences on this line run well past 25 words. "The first reviews found that it called an inherited member of an exported type internal, that the list could grow in the change that broke the rule, and that a function with no braces hid a comment." has 37 words. "The review of those fixes found that a comment inside a function passed again when an exported type was made from what the function returns, and that has one too." has 30. This is one of three instances in the change. The others are line 8 of this entry (38 words) and the comment at scripts/check-tsdoc.mjs:47-48 (about 33 words).

Why here: AGENTS.md, Writing rules, covers "comments, docs, commit messages" and says: "Prefer short words and short sentences. If a sentence runs past about 25 words, find the seam." The change added these lines.

Failure scenario: A reader of the progress log has to keep three findings and their clauses in one 37-word sentence, then a 30-word one, to learn what the reviews found. The writing rule in AGENTS.md exists to stop that. A contributor who copies this entry's style keeps writing sentences the rule forbids.

What to do: Split each list of review findings into one sentence per finding, for example "The first reviews found three defects. The check called an inherited member of an exported type internal. ...".

## 59

`scripts/check-tsdoc.mjs:22`

internalTsdoc takes the set of files to check from whatever the head's tsconfig.json includes. It throws only when a package entry point is left out. A non-entry source file named in `exclude` is dropped silently, with no error.

Why here: AGENTS.md:37 has reviewers skip the TSDoc rule because the gate covers packages/*/src and test. One added exclude line takes a file out of both the gate and the review.

Failure scenario: Probe p699 made a temp repo with tsconfig `exclude: ["packages/a/src/hidden.ts"]`. `src/index.ts` is `export {};` and `src/hidden.ts` is `/** Internal. */ export function h() {}`. internalTsdoc returned {} and did not throw, so the gate reads the file as clean. The probe ran the head's code on the temp repo and stood in for nothing else.

What to do: Compare the program's files with the files on disk under packages/*/src and packages/*/test, and fail on any TypeScript file the program lacks. Alternatively, build the program from a fixed include that the head cannot change.

## 60

`scripts/check-tsdoc.mjs:31`

The check is meant to skip any file under a `node_modules` folder in `packages/`. No test shows that it does. The only test that touches this, `reads a folder whose name only ends in node_modules`, checks the other side: that `my_node_modules` is still read. No fixture puts a file under `packages/a/node_modules/`. In the real repository nothing is installed below a package either: `package-lock.json` has no `packages/*/node_modules/` entry. So the repository test cannot tell whether the skip is there.

Why here: The progress log says the `my_node_modules` fix was test-driven, and the line was rewritten to make that fix. The part of the line that keeps installed dependencies out of the scan now has no test. A later edit could drop it or narrow it, and every test would still pass.

Failure scenario: Delete `|| path.split("/").includes("node_modules")` from line 31, or replace it with `path.includes("/node_modules/")`. Every test in `scripts/check-tsdoc.test.mjs` still passes: no fixture has a `node_modules` segment, and the real repository has no package-level install. Later, npm may nest a conflicting version under `packages/pipeline/node_modules/`, and a source file there imports its `.d.ts`. Every TSDoc comment in that dependency is then reported as an internal breach, and the gate fails on code the repository doesn't own.

What to do: Add a fixture test that imports a module from `packages/a/node_modules/dep/index.d.ts`, where the module has `/** x */ export declare function f(): void;`. Expect `{}`.

## 61

`scripts/check-tsdoc.mjs:62`

`addModule` works out an entry point's exports by hand. It walks `module.getExports()`, and when it meets an `export *` it recurses into the target module and takes every export that module has. The checker the script already holds answers this question directly: `Checker.getExportsOfModule(symbol)` in `typescript/unstable/sync` returns a module's resolved exports, with star exports expanded under ECMAScript's rules. Those rules are what the hand walk leaves out. `export *` never re-exports `default`, and a name the module declares itself shadows the same name arriving through a star.

Why here: The decision this change adds says 'The compiler says what is exported. The check asks TypeScript for the exports of every entry point'. AGENTS.md now tells the review to leave the rule out for this code, so whatever the hand walk wrongly treats as exported passes with nobody looking at it. That is the fail-open direction. The active base decision 'Ask the authority' says the compiler says what a name resolves to, and that a dependency's answer should not be re-implemented by hand.

Failure scenario: Take a package whose `src/index.ts` contains `export * from "./a.ts";` (the repository already has this shape: packages/pipeline/src/index.ts:99 `export * from "./harness.ts"`). Suppose `a.ts` declares `/** Builds the thing. */ export default function helper() {}`. No package exports `helper`, because a star export skips `default`. `addModule(index)` meets the `__export` symbol and calls `addModule(a)`. That loop declares a.ts's `default` symbol, so `helper`'s declaration lands in `exported`. `isExported` then returns true and the comment passes. (Inferred: `getExportsOfModule(index)` leaves `default` out, as the TypeScript checker does for star exports, so the authority would report it.) The same thing happens when `index.ts` has its own `export function f` and `a.ts`, reached by star, also has `/** doc */ export function f`. The checker resolves `f` to index's declaration, but the hand walk marks a.ts's `f` as exported too. In both cases the gate passes TSDoc on internal code, and AGENTS.md:37 has told the conventions review to stay quiet. Nothing in the repository supplies this input today: harness.ts has no default export.

What to do: Expand modules with `checker.getExportsOfModule(moduleSymbol)` and follow each alias with `getAliasedSymbol`, keeping the `ValueModule` recursion for `export * as ns`. Drop the manual handling of `__export`/star declarations. Add tests: a default export reached only through `export *`, and a local export that shadows a star-exported name. Both must be reported.

## 62

`scripts/check-tsdoc.mjs:97`

The new guard stops the walk only when a node is the direct `initializer` of a ParameterDeclaration. A default that sits on a destructured binding element inside a parameter (`{ a = {...} }`), or on a class property initializer, never matches it, so a TSDoc comment there still inherits `shown` from the exported function or class and passes.

Why here: The progress log says this change fixes the case where 'a comment in a parameter's default passed'. That holds only for the top-level default. Nested defaults in the same parameter still pass, so the gate under-reports a case it now claims to catch.

Failure scenario: Take `export function open({ a = { /** Only the default. */ b: 1 } }: { a?: { b: number } } = {}) {}` in an exported package entry. Starting at the PropertyAssignment `b`, isExported climbs ObjectLiteral → BindingElement → ObjectBindingPattern → Parameter → FunctionDeclaration. At no step is the node the ParameterDeclaration's `initializer`: the object literal is the BindingElement's initializer, and the parameter's own initializer is `{}`. The body check never fires either. declaredBy(FunctionDeclaration) is in `exported`, so `shown` becomes true and the comment is not reported, even though the fix for #967 is meant to catch exactly this kind of comment in a default.

What to do: Treat any `initializer` the same way: stop when `each.parent.initializer === each` for ParameterDeclaration, BindingElement and PropertyDeclaration, or for any node whose parent has an initializer equal to it. Add a test with a destructured-parameter default.

## 63

`scripts/check-tsdoc.mjs:33`

`visit` only sees a `/** */` block when the compiler attaches it to a node as `jsDoc`. The decision admits that a block attached to nothing, such as one at the end of a file, is not seen. AGENTS.md line 37 now tells the reviewer to leave the TSDoc rule out for `packages/*/src` and `packages/*/test`, the duty the base line gave it. So nothing enforces the convention for an unattached block. This is one of 3 instances of one shape: an AGENTS.md exemption wider than what the check sees. The others are object-in-call comments under exported constants and same-name replacement.

Why here: The reviewer used to catch this breach, and the gate cannot see it, so after this change it merges silently.

Failure scenario: A contributor ends `packages/core/src/render.ts` with a trailing `/** Helpers below were moved to util.ts. */` block, or puts a `/** */` inside an expression where the compiler attaches no JSDoc. No node carries it in `jsDoc`, so `internalTsdoc` returns nothing for the file and the gate test `finds this repository's breaches to be the listed ones exactly` passes. The reviewer skips it because AGENTS.md line 37 says the gate checks this in `packages/*/src`. Before this change the reviewer enforced the rule there. (Inferred: which placements the tsgo AST leaves unattached. The decision says it misses an end-of-file block.)

What to do: Either scan source text for `/**` blocks that no visited node's `jsDoc` covers and report them as `(no name)`, or have AGENTS.md keep the reviewer on blocks the check cannot see.

## 64

`scripts/check-tsdoc.mjs:96`

`isExported` treats any node that is its parent's `body` as the inside of a function. A `ModuleDeclaration` keeps its `ModuleBlock` in `body` too. So every declaration inside an exported `namespace N { … }` returns false and is reported, even though `addModule` reached the namespace as a `ValueModule` and declared its exports. No test has a `namespace`. The `export * as inner` cases are namespace exports, not namespace declarations.

Why here: The decision promises that the compiler, not where the text sits, decides what is exported. It also lists what the check does not see, and namespaces are not on that list. A real API member would be reported as a breach, and the only way through the gate would be to delete its TSDoc or add it to the list, which can only shrink.

Failure scenario: Take `src/index.ts` = `export namespace N {\n/** API. */\nexport function f() {}\n}`. `addModule` sees `N` as a ValueModule, calls `addModule(N)`, and declares `f`, so on its first step `isExported` sets `shown` to true. On the next step `each` is the ModuleBlock, and `each.parent.body === each` holds for the ModuleDeclaration, so the function returns false. `internalTsdoc` gives `{ "packages/a/src/index.ts": ["N.f"] }` for an exported function. That `ModuleDeclaration.body` holds the ModuleBlock in `typescript/unstable/ast` is inferred from TypeScript's AST shape. I did not read it in the dependency. No package in the repository declares an exported namespace today. The only `declare module` blocks are in `packages/pipeline/src/npm-modules.d.ts`.

What to do: Narrow the body check to function-like parents, for example with `isFunctionLike(each.parent)` or the class static block. Add a fixture with `export namespace N { /** x */ export function f() {} }` that expects `{}`.

## 65

`scripts/check-tsdoc.mjs:47`

The comment above `exportedDeclarations` is a single sentence of about 33 words, spread over two lines. It also runs to a comment block, though one point (members a type inherits from an unexported type count as exported) is all the code cannot say for itself. This is one of three instances in the change. The others are lines 7 and 8 of docs/progress-log/2026-12-27-issue-967-tsdoc-check.md.

Why here: AGENTS.md, Writing rules, applies to comments: "Prefer short words and short sentences. If a sentence runs past about 25 words, find the seam." AGENTS.md, Code, adds: "Assume one line is enough."

Failure scenario: Someone reading `exportedDeclarations` meets a 33-word, two-line sentence. Most of it restates what the function's name and body already say. The rule that inherited members count as exported is the only part the code cannot say, and it sits buried in a trailing clause. AGENTS.md's comment and sentence-length rules exist to stop exactly this.

What to do: Cut it to the non-obvious part on one line, for example "// An exported type's members count as exported, even those it inherits from a type no package exports.".

## 66

`scripts/check-tsdoc.mjs:96`

`isExported` treats any node that is its parent's `body` as being inside a function, and calls everything under it internal. A `ModuleDeclaration` (`namespace N { ... }`, `declare module`, `declare global`) also keeps its block in `.body`. So every declaration in an exported namespace counts as internal.

Why here: The comment and the decision say only "anything inside a function" is internal. A member of an exported namespace is package API: `addModule` even recurses into a `ValueModule` target to collect its exports. Yet `isExported` returns false before it ever looks at `exported`. TSDoc on real exported API would fail the gate, and since the list may only shrink, the author's only way past is to delete legitimate API docs.

Failure scenario: `packages/a/src/index.ts` contains `export namespace Limits { /** The maximum. */ export const max = 3; }`. `addModule` resolves `Limits` (a ValueModule) and adds `max`'s declaration to `exported`. Then `isExported` walks up from the `max` VariableStatement: VariableStatement, then ModuleBlock. The ModuleBlock's parent is the ModuleDeclaration, and `ModuleDeclaration.body === ModuleBlock`, so line 96 returns false. `internalTsdoc` reports `{"packages/a/src/index.ts": ["Limits.max"]}`. The repository test then says the documented exported constant "has a TSDoc comment, and no package exports it". `addedEntries` refuses adding it to the list, so the author has to strip documentation from public API.

What to do: Make the check specific to functions: return false only when `each.parent` is a function-like node (function declaration or expression, arrow function, method, constructor, accessor, class static block) whose `body` is `each`. Do not return false for a `ModuleDeclaration` body. Add a test with `export namespace N { /** doc */ export function f() {} }`.

## 67

`scripts/check-tsdoc.mjs:97`

The new guard only treats a ParameterDeclaration's own `initializer` as internal. A default written on a destructured element of a parameter (a BindingElement's `initializer`) is just as much a default, but the walk climbs through it to the exported function and marks everything inside as exported.

Why here: The progress log line added here says the gap was that 'a comment in a parameter's default passed' and that it is now closed. That only holds for whole-parameter defaults, so the check still lets through TSDoc that no caller can see.

Failure scenario: `packages/a/src/index.ts` has `export function open({ options = { /** Only the default. */ limit: 1 } }: { options?: { limit: number } }) { return options; }`. isExported starts at the `limit` PropertyAssignment and climbs: ObjectLiteralExpression, then BindingElement `options` (its initializer is the literal, but no rule checks for that), then ObjectBindingPattern, whose parent is the Parameter but is not that Parameter's initializer, then FunctionDeclaration `open`, which is in `exported`. So `shown` becomes true, and internalTsdoc reports nothing for `open.options.limit`, the same comment the new test expects to be reported when it is written as a whole-parameter default.

What to do: Also return false when `isBindingElement(each.parent) && each.parent.initializer === each`, which covers defaults at any depth of a binding pattern. Arguably this should apply to any initializer that is not part of a declared type. Add a test that uses `export function open({ options = { /** Only the default. */ limit: 1 } } = {})`.

## 68

`scripts/check-tsdoc.mjs:33`

The check finds TSDoc only through `node.jsDoc`, which the parser sets only on a node the comment precedes. A `/** */` block with no following node (last in a class body, interface body, object literal, function body) has no owner and is never visited.

Why here: AGENTS.md:37 tells reviewers to leave the TSDoc rule out for packages/*/src and test because this gate covers it. A comment the gate cannot see passes both the gate and the review.

Failure scenario: Probe p719 built a temp one-package repo and ran the head's internalTsdoc. `class K { x = 1; /** Trailing. */ }`, `function g() { /** In empty block end. */ }`, `interface I { a: 1; /** Trailing. */ }` and `const o = { a: 1, /** Trailing. */ }` each returned {}, so the gate reads them as clean. Only the end-of-file block was reported, as "(no name)". The probe ran the real code and stood in for nothing except the temp repo.

What to do: Also scan the source text for `/** */` comments, for example with the scanner or `getLeadingCommentRanges`, and report any that no visited node's `jsDoc` accounts for. Alternatively, drop the claim from AGENTS.md.

## 69

`scripts/check-tsdoc.mjs:31`

The change rewrote the node_modules exclusion on line 31, but its only new test covers the case the skip should not catch (`my_node_modules`). No test anywhere puts a source file under a real `packages/*/node_modules/` folder, so nothing would fail if the skip stopped working.

Why here: This line is the one the change edits. The new test would still pass if the rewrite matched nothing at all, for example `path.split("/").includes("node_modules/")`, which can never match a segment, or if the whole `|| …` clause were deleted. Every fixture made by `found()` and the repository-wide test have no file under `packages/x/node_modules` in the program, so that half of the condition is never run.

Failure scenario: Change line 31 to `!path.startsWith("packages/") || path.split("/").includes("node_modules/")`, which is always false for a segment, or delete the `|| path.split("/").includes("node_modules")` clause. Every test in scripts/check-tsdoc.test.mjs still passes, including "reads a folder whose name only ends in node_modules", because no fixture holds a file in a real node_modules folder under packages/. Merged, a package whose dependency npm installs in `packages/x/node_modules` (the version-conflict case, where npm does not hoist it) would have that dependency's internal TSDoc reported as breaches. The check would then fail on code the repository does not own.

What to do: Add a fixture that imports a file from `packages/a/node_modules/dep/index.ts` and holds an unexported TSDoc comment there. Assert that the result leaves out that path, next to the existing `my_node_modules` test.

## 70

`scripts/check-tsdoc.mjs:97`

The new guard treats only the initializer of a `ParameterDeclaration` as a default. A default inside a destructured parameter, such as `({ limit = { /** doc */ x: 1 } }: T)`, is the initializer of a `BindingElement`, so a TSDoc comment there still walks up to the exported function and passes. The test covers only the plain `options = {…}` form.

Why here: The progress log says the review found 'that a comment in a parameter's default passed' and that it is fixed. This fixes one way of writing a default and leaves the destructured form, the same class of defect, still passing. This is a suspicion: I traced the walk by reading `isExported`, not by running it.

Failure scenario: `packages/a/src/index.ts`: `export function open({ limit = { /** Only the default. */ x: 1 } }: { limit?: { x: number } }) { return limit; }`. I traced `isExported` by reading it, not by running it:
1. The walk starts at the PropertyAssignment `x`, then moves to the ObjectLiteral.
2. The ObjectLiteral's parent is a BindingElement, not a ParameterDeclaration, so line 97 does not return false.
3. It continues to the BindingElement (parent ObjectBindingPattern), then the ObjectBindingPattern (it is the parameter's `name`, not its initializer), then the Parameter, then FunctionDeclaration `open`.
4. `open` is in `exported`, so `shown` is true.
`internalTsdoc` therefore returns `{}` for this file, though the comment is only on a default value, which is exactly the case the change and its progress-log entry claim now get reported.

What to do: Treat an initializer of a `BindingElement` the way line 97 treats a parameter's, for example `(isParameterDeclaration(each.parent) || isBindingElement(each.parent)) && each.parent.initializer === each`. Add a test with a destructured parameter default to the new test at line 229.

# Fix 88d1ede5f...d939ab5d1

## 71

`docs/design.md:345`

This change adds two `Amends:` declarations and a paragraph to docs/decisions/2026-12-28-publishing-needs-a-shared-review.md. They formally change the rule that an unresolved acknowledgement fails the status `melian publish` sets: where the base writes `trust.writers: true` out, a finding to acknowledge no longer fails it. The change leaves docs/design.md alone. Its publishing section still says, with no exception, "A block or unresolved acknowledgement maps to `failure`", and line 368 points readers to the as-built rule this change amends.

Why here: AGENTS.md says: "If you change a decision, change the document in the same commit and add a decision file to [docs/decisions/](docs/decisions/), the decision log." Here the decision log changes but docs/design.md does not. AGENTS.md also says: "Update documentation in the same change whenever behaviour diverges from what is documented." Inferred: design.md was already out of date at the base, because the earlier commits on this branch changed the behaviour. This change is the one that records the decision change, so the rule ties the design.md update to it.

Failure scenario: A contributor reads docs/design.md, as AGENTS.md tells them to before changing anything. They learn that `melian publish` always fails `melian/review` on an unresolved acknowledgement. In a repository whose base sets `trust.writers: true`, the code now decides the status from the shared reviews, and an acknowledge-only finding leaves it green. The decision this change edits says so, and so does docs/guidelines/cli.md. The contributor either writes a test or fix that brings back the old mapping, or reports the green status as a bug. The reason is that docs/design.md still contradicts the decision the change amended.

What to do: Edit docs/design.md lines 344-353 in this commit. Say that where the base writes `trust.writers: true` out, the shared reviews decide the status `melian publish` sets, and a finding to acknowledge leaves it green, as docs/guidelines/cli.md already says. Link the 2026-12-28 decision beside the as-built rule at line 368.

## 72

`packages/cli/src/commands.ts:711`

Whether the shared-review gate applies is decided by `pullRequest.base.ref === pullRequest.base.defaultBranch`, which is the base ref the PR names at the moment `melian publish` runs. Any PR author can change it by retargeting. When it is false, `shared` is undefined: `unshared` is skipped, `checked` is left out, and the provider is not proxied, so this machine's own review sets `melian/review` on the head SHA by itself. A GitHub commit status belongs to the SHA, not to the base, so it stays in place after the PR is retargeted back to the default branch.

Why here: The change makes this branch the only thing between a single machine's review and the status that branch protection trusts. The decision promises (line 27) that no blocking comment sits under a green status except in the one case it lists. That case is a red-then-moved PR missing a finding. It does not cover the author retargeting a PR on purpose to switch the gate off and then retargeting it back.

Failure scenario: 1. The repository's base `melian.yaml` sets `trust.writers: true`. The shared Actions round of PR #7 (head H, base main) finds a P1, so `melian/review` on H is `failure` and a "must not merge" comment is posted.
2. The PR author retargets #7 to `release`, a branch whose tip matches main's (GitHub API PATCH base).
3. A maintainer runs `melian review "#7"` on a laptop. The laptop's models miss the finding, which is the exact case the decision's Problem section describes. The maintainer then runs `melian publish "#7"`. Because `base.ref` ("release") is not `defaultBranch` ("main"), `shares` is false and `PullRequestStatus.over` never wraps the provider. The task's `postStatus` sets `success` on H from the laptop's clean verdict.
4. The author retargets #7 back to `main`. Inferred: retargeting fires `pull_request.edited`, which a workflow with the default `pull_request` types does not run on, so no shared round resets the status. H now shows `melian/review: success` under the shared review's blocking comment, and branch protection lets the merge through.
I could not trace step 4's workflow trigger in this repository. A workflow listening to `edited` would close the gap.

What to do: Don't let a base ref the author can change switch the shared decision off for a head that already has shared rounds. For example, when the head is in the repository itself and the default branch's records hold a round of this head, decide the status from them, or refuse. Or make publish for a non-default base set the status under a context that the default branch's protection does not read. At least, name this sequence in "What this gives up" so the promise on line 27 matches the code.

## 73

`packages/cli/src/commands.ts:716`

`PullRequestStatus.of` now gets `{ at }`, so every `#read` runs `checkApproved` against the head being published, and that includes the re-read `post()` does after it has set the status. `post()` is built so that a head that moved after `set()` ends the loop and returns the status it set (`after.status.head !== status.head`). With `at` in place, that re-read throws `its status was not decided` before the comparison runs, so a push that lands after a successful `set()` turns a finished publication into a failure.

Why here: The change only wanted to stop the status being *decided* for a pushed head. But the second check also covers the moment after the status has already been set on the right head. In that case the error escapes `postStatus` inside the publish task at publish.ts:1038. The task ends `failed`, `PublishedDocument` never records the status it set (the commit at 677–687 is skipped), and `melian publish` exits 1 saying no status was decided, even though the review and the status were both posted.

Failure scenario: A user runs `melian publish "#7"` on a repository whose base writes `trust.writers: true`, so `shared` is set. The publish task posts the review and reaches `postStatus(status)` (publish.ts:1038). `revalidate()` passes, and the proxied `setStatus` calls `shared.post()`. Its first `#read` passes `checkApproved`, and `set()` puts the pooled status on head H. The author then pushes H2. The re-read in `post()` (review-status.ts:93) fetches the pull request at H2, and `checkApproved` throws a CliError ending `so its status was not decided`. That error passes through `postStatus` into the task's catch. It is not a `TargetMoved`, so the task ends `failed` and the PublishedDocument status record is skipped. publishReview rejects, and the CLI exits 1 saying its status was not decided, while H already has the review and the status on GitHub. Before this change, the re-read saw `after.status.head !== status.head` and returned the status it set, so the publication succeeded. Inferred and not run: the timing of the push between `set()` and the re-read.

What to do: Use `at` only to check the read that decides the status, before `set()`. In `post()`, read again after `set()` without the approved-head check, or catch the head-moved refusal there and return the status already set, as the existing `after.status.head !== status.head` branch was meant to do.

## 74

`packages/pipeline/src/publish.ts:1416`

The new `checked` guard compares the checked verdict with the one stored when publishReview first reads it, and commit 2 (line 1464) compares that with the round again. The publish task does not use either copy. At line 714 it reads `reviewRounds.items[target.roundId].verdict` once more, and it only refuses a round that is no longer current or has no verdict. `RoundWriter.record` replaces the current round's verdict in place, through `keep`. A local `melian dismiss` does exactly this: it calls `keep(revision, task)` and its adjudication task then calls `record`. So the round can get a new verdict without a new round ID. If that happens after commit 2 and before the task reads it, the task posts a verdict nobody checked. Nothing in PublishInput carries the checked verdict or its fingerprint, so the task cannot notice.

Why here: The progress log says 'Publication is now handed the verdict that was checked, and refuses another.' That only holds up to commit 2. If the posted verdict's status differs from `own()`, `PullRequestStatus.over` passes it straight to `provider.setStatus` and skips the shared decision. That is the 'green over red' outcome the decision rules out. The window is wider than it looks, because earlier unfinished publish tasks are resumed and awaited at lines 1479-1491 before the new task runs.

Failure scenario: Shared repository, PR #7. Process A runs `melian publish "#7"`. `own` has one acknowledge finding that the shared records hold, so `unshared` returns []. A's publishReview passes the new `checked` comparison and commit 2. Then it waits on an interrupted earlier publish task it is resuming. Meanwhile process B on the same machine runs `melian dismiss "#7" <id> --kind wont-fix`. B's transaction calls `RoundWriter.keep`, so the round ID stays the same, and its adjudication task calls `RoundWriter.record`, which writes a new verdict into `items[roundId]`. A's publish task then reads that round at line 714. It is still current and has a verdict, so the task posts it. Its `publishable().reviewStatus()` no longer equals `own()`, so `over()`'s setStatus sends the machine's own status ("success") to GitHub instead of the status pooled from the shared reviews. The shared status could be failure. Inferred and not traced: whether the dismiss adjudication can finish inside this window while ReviewIndex.adjudication is set. `reviewing` checks only for undefined, so it does not stop this. A test that runs a dismiss adjudication between commit 2 and the task's snapshot would settle it.

What to do: Bind the task to the checked verdict. Put its fingerprint, or the stored verdict itself, into the PublishTarget or PublishInput written in commit 2. In the task, compare `Verdict.from(storedRound.verdict).fingerprint()` with it, and end as superseded when they differ. Alternatively, make `record` refuse to overwrite a round that a publish target names.

# Fix 8e95fb4a5...846ef62d3

## 75

`packages/pipeline/src/review.ts:3557`

The new failed-run planner routing is tested only after a content-filter refusal. A usage-limit or transient-error failover leaves `planned.refused` absent, so the outcome producer drops the planner's answering model; this reader then identifies the first, unsuccessful model as the finder. The tests consequently allow the answering planner to verify its own claim first.

Why here: This change now relies on `outcome.planner.model` for the own-model guard, but that field is currently preserved only for content refusals. The added test at 6393 uses `flagged`, which always populates the refusal metadata and hides that dependency.

Failure scenario: Use the setup of probing-level.test.ts:6393 with heavy route [refusing, plan], light route [probe], and verifier route [plan, probe], but replace `flagged` with a model error `usage_limit_reached`. `plan` reports the reading finding, then the prober fails. `refusedBefore` returns no refusal metadata, and run() returns the prober failure without `planner`. candidatesFor falls back to heavy's first model `refusing`, leaving verifier order [plan, probe]; the claim's own author `plan` judges first instead of `probe`. The existing new test exercises only the content-filter variant; no routing assertion covers this regression.

What to do: Parameterize the failed-probing-run test with a `usage_limit_reached` reply as well as `flagged`, and retain the assertion that `probe` judges first. Preserve or recover the planner's answering model for non-content-filter failovers too.

## 76

`docs/progress-log/2026-12-12-issue-766-fix-4.md:5`

The first bullet of the new progress-log entry is one sentence of about 45 words. It joins three thoughts with a colon and a chain of 'and … so … and': which round raised the finding, what the code read, and why a version-1 run fails.

Why here: AGENTS.md, Writing rules, covers docs: "Prefer short words and short sentences. If a sentence runs past about 25 words, find the seam." It also says: "One thought per sentence, one idea per paragraph." This entry is new prose that the change adds.

Failure scenario: A reader of the progress log meets one 45-word sentence on line 5 that holds the finding, the faulty read and the migration cause together. To learn why a version-1 run has no planner source, the reader has to untangle the clauses. Root AGENTS.md says a sentence past about 25 words should be split at its seam and should carry one thought, and this one carries three.

What to do: Split the sentence at its seams. For example: "The Actions round on 8e95fb4a5 raised `720b60e8df977ef2`. To choose a claim's finder, the review read the run's planner source as `lensSources(...)[1]!`. A run migrated from a version-1 lens task has no level, so it has one source, and the review failed with a `TypeError`."

## 77

`packages/pipeline/src/review.ts:3561`

The own-model/role routing is applied only through `request.plan?.verifierRoute(finder)`. When the public optional `plan` argument is omitted, the configured route is used without moving the finder last, and an unrouted planner claim still borrows the prober's route rather than its newly selected finder route.

Why here: Raw library and eval callers legitimately omit a plan. In that supported mode omission either grants the finder first judgement of its own claim or sends a planner claim through a different role's models, so the changed per-role routing contract does not hold.

Failure scenario: Two supported no-plan calls fail. (1) With `heavy: A` and `verifier: { model: A, fallbacks: [B] }`, A writes the claim; the configured branch keeps `[A, B]`, so A judges itself first, while an equivalent plan yields `[B, A]`. (2) With no verifier route, planner route `[A]`, and prober route `[B]`, the planner reports a reading claim; `finder` is A, but line 3576 borrows `[B]`, not the finder's route `[A]`. Omitting the optional plan therefore changes both independence and which configured role pays for/judges the claim.

What to do: Resolve a role-aware route in every branch, then apply one common stable partition. For an unrouted planner claim borrow `run.route`; for a prober claim borrow `run.probe?.route ?? run.route`. At minimum move an exact finder reference last, or make a resolved plan mandatory for verification.

## 78

`packages/pipeline/src/review.ts:3554`

For a failed probing run, planner claims use `outcome.planner?.model`, but that field is recorded only when the planner encountered a content-filter refusal. A planner that failed over for a usage limit or transient provider failure and then completed is not recorded when the prober later fails.

Why here: The new finder selection then falls back to the planner route's first model instead of the model that actually wrote the claim. The verifier demotes the wrong model, allowing the actual planner to judge its own reading claim first and keying the candidate under the wrong finder/route.

Failure scenario: Planner route `[A, B]` starts on A. A returns `subscription_sharing_usage_limit_exceeded`, so the required provider-limit failover moves to B. B reports a reading finding and records the attack plan. The prober then fails, producing a non-`done` lens outcome. Because A's failure was not a content-filter refusal, lines 987-990 attach no `planner` record; `answered` is undefined and line 3561 chooses A. With verifier route `[A, B]`, A is moved last and B—the model that wrote the claim—judges it first.

What to do: Persist the planner's answering model on every failure that occurs after the planner completed, not only when `planned.refused` is present, and use that value here. For example, always attach `{ model: planned.model, refused: planned.refused ?? [] }` to a failed probing outcome (with a suitably named type).

## 79

`packages/pipeline/src/review.ts:3557`

The new planner-model lookup loses the answering model after ordinary failover when the prober subsequently fails. A failed run keeps `planner.model` only when `planned.refused` exists, and that field records content-filter refusals, not authentication failures, usage limits or transient errors.

Why here: This change now relies on that refusal-only metadata to guard the planner's reading claims. A freshly executed planner that moved to a fallback for any other reason is mistaken for its route's first model, allowing the actual planner model to verify its own claim first. The new failed-run test exercises only content refusal, where the metadata happens to exist.

Failure scenario: Use planner route [faux/limited, faux/plan], prober route [faux/probe], and verifier route [faux/plan, faux/probe]. `limited` hits its usage limit; `plan` reports a reading finding and completes its attack plan; the prober then ends unanswered. `refusedBefore` returns no `refused`, so the run returns the prober failure without `planner`. The added lookup consequently selects faux/limited as finder and leaves faux/plan first in the verifier route, rather than moving the model that actually answered last. The review still fails for the lens, but its planner claim is judged by the wrong first verifier.

What to do: Keep the successful planner's answering model on failed probing outcomes regardless of whether any model refused content, and add the failed-prober test with a usage-limit or authentication failover.

## 80

`packages/pipeline/src/review.ts:3557`

A failed probing run preserves its answering planner model only when an earlier planner attempt had a content-filter refusal. This new lookup therefore loses the answering model after ordinary usage-limit, authentication or retryable-error failover.

Why here: For those supported failovers, run() returns the prober failure without planner metadata because planned.refused is undefined. The new finder selection then demotes the planner route's first model, allowing the actual planner to judge its own reading claim first. The added regression covers content refusal only.

Failure scenario: Configure planner route [faux/limited, faux/plan] and verifier route [faux/plan, faux/limited]. The first planner request returns a supported usage-limit error (not a content-filter refusal); faux/plan reports a reading finding and records an attack plan. Let the prober fail before completing its attack. refusedBefore records no content refusal, so run returns the failure without outcome.planner. candidatesFor chooses faux/limited as finder and leaves faux/plan first in the verifier route; faux/plan judges the claim it actually wrote.

What to do: Preserve the answering planner model whenever the prober fails, independently of whether any content refusal was recorded, and cover a usage-limit failover followed by prober failure.

## 81

`docs/progress-log/2026-12-12-issue-766-fix-4.md:1`

The heading mentions issue #766 without a link. This is one of two new headings with the same breach; the other is fix-3.md:1.

Why here: AGENTS.md says: "Link every GitHub issue and pull request you mention, in chat and docs. Only GitHub's own UI turns a bare number into a link." Linking the issue on line 3 leaves the heading's mention unlinked.

Failure scenario: A reader opening either fix-3.md or fix-4.md outside GitHub cannot follow the bare “Issue #766” in its heading. Both headings violate the requirement to link every mention.

What to do: Link the issue in this heading or remove its number. Fix the matching heading in fix-3.md too.

## 82

`packages/pipeline/src/review.ts:3558`

A non-`done` probing outcome always discards the prober model and falls back to the prober route's first entry, even when a later reminder failed after a fallback model had already answered and reported the claim.

Why here: The changed per-role finder logic can therefore demote the wrong verifier model for probe-backed claims. The actual prober that wrote the finding may remain first and judge its own claim.

Failure scenario: Prober route `[A, B]` starts with A, which hits a provider limit, then B answers, reports a probe-backed finding, but leaves another attack open. The host sends the prober reminder; that reminder exhausts or fails, so `probe` returns the non-`done` reminder outcome and loses B from the earlier successful `answered` value. Lines 3558-3561 select A. With verifier route `[A, B]`, A moves last and B—the reporting prober—judges its own claim first.

What to do: Retain the prober model that most recently answered whenever a later prober reminder or completion fails, and carry it on the failed outcome (or another durable role result). Use that recorded model here before falling back to the route's first entry.

## 83

`packages/pipeline/src/review.ts:3553`

The new planner-finder lookup only recovers a failed probing run's planner model from `outcome.planner`, even though ordinary failover does not populate that field.

Why here: It resolves the finder to the route's first model instead of the fallback planner that wrote the claim, allowing that actual finder to be first verifier of its own finding.

Failure scenario: Probe p1853 ran the head end-to-end probing-level scenario with a fake provider: planner `refusing` returned `usage_limit_reached`, planner fallback `plan` reported a reading finding and recorded an attack, then the real probe runner ran a failing probe and the prober ended unfinished. The verifier call log asserted the independent `probe` model should be first, but head selected `plan` instead (`expected 'probe', received 'plan'`). The fake provider was the sole stand-in; planner, prober, candidate formation, and verifier routing all ran.

What to do: Recover the completed planner model for every prober failure mode, or preserve it in the run outcome independent of whether the prior model refused content.

## 84

`packages/pipeline/src/review.ts:987`

When a prober fails after its planner failed over due to an ordinary provider error, the run drops the model that actually authored the planner's reading finding.

Why here: Candidate formation then falls back to the planner route's first model rather than moving the actual finder last, so the actual finder is selected as the first verifier of its own finding.

Failure scenario: Probe p1853 ran the head end-to-end probing-level scenario with a fake provider: planner `refusing` returned `usage_limit_reached`, planner fallback `plan` reported a reading finding and recorded an attack, then the real probe runner ran a failing probe and the prober ended unfinished. The verifier call log asserted the independent `probe` model should be first, but head selected `plan` instead (`expected 'probe', received 'plan'`). The fake provider was the sole stand-in; planner, prober, candidate formation, and verifier routing all ran.

What to do: Carry the completed planner model for all prober failure outcomes, not only when `planned.refused` is present.

## 85

`packages/pipeline/src/review.ts:3557`

The new planner-finder lookup loses the answering model when the planner failed over for a non-content error and the prober subsequently fails. Failed runs retain `planner.model` only when `planned.refused` exists; usage-limit, authentication and transient failovers do not populate that field.

Why here: For these newly handled planner claims, the fallback selects the planner route's first model rather than the fallback that actually reported the claim. A verifier route starting with that fallback consequently lets the planner judge its own claim first, despite having another judge available. The added failed-run test covers content refusal only.

Failure scenario: Use a planner route [faux/limited, faux/plan], a prober on faux/probe, and verifier route [faux/plan, faux/probe]. Let limited return usage_limit_reached, plan report a reading finding and finish its attack plan, then let the prober fail. converse returns planned.model=faux/plan without planned.refused, so run returns the failed probing outcome without planner. candidatesFor chooses faux/limited as finder and leaves faux/plan first in the verifier route; the model that reported the claim judges it before faux/probe.

What to do: Retain the successful planner's answering model on every later probing failure, independently of whether a content filter refused an earlier attempt, and add a non-content-failover regression test.

## 86

`packages/pipeline/test/verification.test.ts:2661`

The version-1 regression fixture is current task input relabelled as version 1, not input written by that version.

Why here: AGENTS.md states: "A stored-shape fixture is written by the version it claims, and every version bump ships a reopen test." Cloning original.input preserves today's code/packages identity and later fields; genuine pre-build-identity tasks instead end aborted at the builtHere guard. This test therefore demonstrates the artificial no-level case, not genuine version-1 resumption.

Failure scenario: The test creates today's task input with definition.version=1, then expects verification after migration. A real version-1 task has no code/packages build identity and ends aborted at review.ts:717–719 instead. Readers take the synthetic fixture as historical resume coverage when it did not come from the claimed writer.

What to do: Use a fixture recorded by the version-1 writer for compatibility coverage. If a synthetic no-level routing unit test is needed, name it as such rather than as a historical stored task.

## 87

`packages/pipeline/src/review.ts:3557`

A failed probing run retains its answering planner model only when an earlier planner attempt was content-filtered. After ordinary failover (usage limit, authentication or outage), outcome.planner is absent, so this new lookup identifies the first planner model as the finder instead of the fallback that reported the claim.

Why here: With a verifier route beginning with that fallback, the planner judges its own reading claim first, defeating the own-model ordering this change adds. The new failed-run test exercises a content refusal only.

Failure scenario: Use the new plannerFirst setup with heavy [provider/refusing, provider/plan] and verifier [provider/plan, provider/probe]. Let refusing return usage_limit_reached (the existing probing tests exercise this failover), then let plan report a reading finding and record its plan. Let the prober fail as in the new failed-run test. refusedBefore returns no refused field for a usage limit, so run returns the prober failure without planner. candidatesFor uses provider/refusing as finder and leaves provider/plan first, so the claim's own planner judges it rather than provider/probe.

What to do: Retain the answering planner model on every probing failure after planning, independently of refused models, and test a usage-limit failover followed by a prober failure.
