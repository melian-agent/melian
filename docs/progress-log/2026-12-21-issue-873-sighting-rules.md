# Each open sighting is closed on its own

For [issue #873](https://github.com/melian-agent/melian/issues/873). The coverage reader now applies [the decision that a round acts on the answer it rebuilt](../decisions-archive/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md#what-a-judgement-applies-to), its section "What a judgement applies to", to every sighting of a finding.

## The problem

The reader applied a claim to a finding once the claims named every standing sighting's source and their cited entries matched. It compared no finding text. Round 1 sighted F with a P0 failure scenario, and no verifier judged it. Round 2's lens reported F again with a P3 scenario at the same source and entries. The verifier refuted the P3 text, the claim applied to both sightings, and F read refuted though nobody judged the P0.

## What changed

`Judgements.of` in `packages/pipeline/src/coverage-reader.ts` closes each open sighting on its own:

- A standing sighting is closed by a claim whose `from` names its lens record and finding hash, or by a dismissal that applies to it. A probing sighting also needs the claim's `probed` to name its record. The claim must name the sighting's source, cite every entry the sighting cites, have a model the committed verifier route accepts, and carry the present `verifierVersion`.
- A claim of payload version 5 or earlier, a claim with an empty `from`, as a static check's is, and a fix check's claim, which names `checks`, close nothing. A finding such a claim covered is a candidate again.
- A fallen sighting is open while its variant owes its file for `changedFinding`. The debt now ends only when a sighting by the same variant stands again at the fallen sighting's severity or higher. A claim that applies to the re-sighting and refutes it keeps the debt, by the maintainer's answer "855 refuted resight keeps debt" of 2026-12-21.
- A sighting whose lens has left the policy for its file is open, and is no candidate, standing or fallen. No claim closes it; only a dismissal will, once [issue #889](https://github.com/melian-agent/melian/issues/889) builds one that names a fallen sighting.
- A finding is decided once every open sighting is closed. It reads dismissed when dismissals close every one, otherwise verified when a closing claim confirms it or finds it plausible, and refuted when none does. `ReadFinding.open` lists the lens records of the sightings still open, and `melian coverage` prints the finding as not reviewed while any is.

`FilePolicies.verifierAccepts` in `packages/pipeline/src/policy-digest.ts` answers which models the committed root `melian.yaml`'s verifier route accepts: its `accept` list, or its model and fallbacks. A verifier with no route of its own borrows the heavy, medium and light tiers, as `ReviewPlan.verifierRoute` does, by [the decision on what the sighting rules settle and leave](../decisions-archive/2026-12-21-what-the-sighting-rules-settle-and-leave.md). The review's own configuration, which a preference file can widen, never decides it, by the coordinator's answer of 2026-12-21 relaying the maintainer's "805 preference model limit named".

## Left for issue 889

By the coordinator's answer of 2026-12-21, no dismissal closes a fallen sighting here; the sighting stays owed. Three rows of the decision's table are left for [issue #889](https://github.com/melian-agent/melian/issues/889): "131a39ba, a fallen sighting dismissed", "Edited after a dismissal" and "Restored after a dismissal". The decision's "Probing check" row stays unbuilt until [issue #865](https://github.com/melian-agent/melian/issues/865).

## Choices of the builder's

- A re-sighting keeps the debt when any claim that applies to it refutes it, even beside a confirmation, which fails closed. The coordinator's record of the ruling says "a re-sighting that an applying claim refutes".
- A sighting's lens has left the policy when no present lens of its name applies to the changed file its citation reaches. A sighting whose file is no longer in the change is not counted as left.
- A verifier route that sets only `thinking` counts as no route, as the plan reads it.

## Tests

`packages/pipeline/test/coverage-reader.test.ts` gains a describe, "one rule for every sighting", with a test for each reader row of the decision's table that [issue #873](https://github.com/melian-agent/melian/issues/873) builds. They cover P0 and P3, one sighting at a time, all plausible, the version 5 claim, the verifier's model and version, the probing sighting, cca5e9e1, b48717a5, 8a1987c1, the refuted re-report, the empty `from`, the probing check's `checks` claim, and 450a9c0a. Thirteen earlier tests wrote version 5 claims, or version 6 claims naming records no round held. They now write a round's own records with `judged`. Some expectations changed because the rule changed:

- A version 4 or 5 claim leaves its finding a candidate.
- A dismissal of one sighting no longer hides the other.
- Claims split across two verifications now close each sighting.
- A fallen sighting that still owes its file leaves its finding open, in six tests that read it as fallen, and in the case "4a: merged, different evidence, y.ts changes", which read a candidate.

`packages/pipeline/test/policy-digest.test.ts` tests `verifierAccepts`: the accept list alone, the model and fallbacks, the borrowed lens tiers, and a review configuration that tries to widen it.

## The mutation proof

`coverage-reader.ts` and `policy-digest.ts` guard trust: they decide which judgement applies to which sighting, and which verifier's claim counts. [The inventory](2026-12-21-issue-873-sighting-rules-mutants.json) lists every mutant of the range, from `melian mutants list origin/main...HEAD --claims-in` both files, at beda5eee3. It holds 228 generated mutants in those files.

Each mutant was first applied and its whole test file run, only to find a test that fails. 31 survived that first pass. Twenty are killed by the tests the second commit adds. Eight went with the code they mutated. The dismissal check lost a clause that decided nothing. The verifier's accepted models are now gathered from the routes that exist. Three are equivalent, and so is one mutant the rewrite made, each with its reason in the inventory. They are two placeholders that can never match a record ID, a model guard that only a version 6 claim reaches, whose schema requires the model, and a placeholder model that a verification's model pattern refuses.

Then each of the 224 others ran against its named test alone, at beda5eee3. All 41 named tests passed unmutated, each collected alone, and every one of the 224 mutants failed its named test: 204 killed by a test as the first commit wrote it, 20 by a test the second commit added.

## Fix pass on the first reviewed head

The three reviews of d27bee9, the first reviewed head, found four defects in the reader. Each fix is its own commit, and each began with a test that failed on d27bee9 for the reported reason and passes after the fix.

- 57f2a35: a claim closed a probing sighting whose record no round naming the claim's verification named (finding 2fcc5754b2b7b3df, and the review of record's R1). Before the fix the new test read the finding `refuted: 1`; it now stays open. `CountedRecords.of` keeps, for each record, the records named beside it by every round that names it.
- 20aad33: a claim applied while an entry only it cited had changed (finding 12ff6db94fa0bda0). Before the fix the test read `refuted: 1` after `y.ts` changed; it is now a candidate again. The arrival-order case "4a: merged, different evidence, y.ts changes" now reads candidate where it read open, since the refutation no longer applies to the correctness sighting either.
- a225e59: the reader asks whether a sighting's lens has left the policy. When git could not say where the head's files went, as with a copy, it asked of every changed file, so a lens covering another file kept an old claim applying (findings 732ea822d4a89954 and 3c591963a5485033). Before the fix the test read `candidate: true`; now a standing sighting is judged by its own file. The earlier test that expected the old answer is rewritten from the finding's scenario.
- cd32b3b: the plan dropped open findings, and left out which sightings were open (findings f4e86bb9ac134c8d and 658a28a6dc1ec23f, and the review of record's R2). Before the fix the test's plan held `findings: []` at `v: 1`. The plan is now version 2, by [the decision that a plan carries its open findings](../decisions-archive/2026-12-21-a-plan-carries-open-findings.md).

The advisories went into e7896c1. It puts the earlier decision's table back as `main` holds it, since that file is another entry's, and records the verifier's borrowed tiers in [a decision of their own](../decisions-archive/2026-12-21-what-the-sighting-rules-settle-and-leave.md).

The mutation proof covers `coverage-reader.ts` over d27bee9...e7896c1, in `2026-12-21-issue-873-fix-pass-1-mutants.json`. The enumerator generated 49 mutants. The discovery pass, which ran the whole test file against each, found two survivors. Both are placeholder seeds that can never equal a 64-hex record ID, so they are equivalent, each with its reason. The other 47 were each run against their named test alone, at e7896c1. Each of the 7 named tests was collected alone and passed unmutated, and all 47 mutants failed.

## Fix pass on the first range round

A round of this branch's build over d27bee9...f294cca, on 2026-12-24, ran every lens and the verifier. It raised nothing blocking, three acknowledge findings and five advisories.

- 5cb6713: the records named beside a verification came from every round that listed its ID, whatever that round's revision (findings 1197b464b71795d9 and c0752f0db1300053). A round at another revision could so vouch for probes the claim's own round never named. Before the fix the new test read `refuted: 1`; the probing sighting now stays open. One map, keyed by the revision, key and ID that make a record count, replaces the set and the map keyed by ID alone.
- The arrival-order loop of the round-naming test proved nothing, since a record set sorts its records by ID (finding eced69903ebb020e). The test now builds rounds whose IDs sort each way.
- Findings 1720584c78935fe6 and ea413ac64b67ee18 ask for the "Not yet built" marks back in the earlier decision's table. They stay out. The table lists the tests each part owes, and another entry's file is not this change's to edit. Instead [the decision this change adds](../decisions-archive/2026-12-21-what-the-sighting-rules-settle-and-leave.md) amends that one, and says which three rows wait for [issue #889](https://github.com/melian-agent/melian/issues/889).
- Finding 6c836479ea06554b is a part of the rule not built yet. The policy answers which lenses apply to a changed file only. So a standing sighting on an unchanged file never reads as left by its lens, and a claim still closes it. [issue #897](https://github.com/melian-agent/melian/issues/897) builds it.

The mutation proof covers `coverage-reader.ts` over f294cca...5cb6713, in `2026-12-21-issue-873-fix-pass-2-mutants.json`. Of 29 mutants, one is an equivalent placeholder seed. The other 28 each failed their named test, run alone with the rewritten test in place. Each of the 5 named tests was collected alone and passed unmutated.

## Fix pass on the first final rounds

On 2026-12-24 a full round of this branch's build over 7716019 ran every check, and blocked nothing. The `melian round` workflow's round over the same head read not reviewed, since the prober asked for a probe Melian refused. `main` now holds the fix for [issue #893](https://github.com/melian-agent/melian/issues/893), and this pass merges it. No code that decides anything changed here.

- The decision's example said this repository's `melian.yaml` gives the verifier no route (finding 34e0782a67282afd). It gives one. The example now names no repository.
- Finding e0417a073bdb6b2c showed that the limit named in the pass above loosened the earlier decision. By the coordinator's answer of 2026-12-24, the rule stands whole, and its part on an unchanged file is marked not built. [Issue #897](https://github.com/melian-agent/melian/issues/897) builds it.
- Three tests passed because their claim was version 5 or an earlier verifier's, not for the reason they name (findings e951091e16d59ec6, ae3ca18c43595ccc and 13c0bd4527e4f5c2). Each now uses a claim that only the named rule stops.
- New tests cover a claim whose `from` names two sightings (finding 8202da1ac563ae9c), a dismissal after a lens leaves the policy, a re-sighting both refuted and confirmed, and the light tier the verifier borrows.

Nine mutants, one or more for each test above, each failed their named test run alone at 7e25915, where every named test passed unmutated:

| Mutant | Test |
| --- | --- |
| `from` matched with `every`, not `some` | closes each sighting a claim's from names, two records of one source included |
| The cited-entries check removed | applies no refutation that carries another finding's entries (1e) |
| The cited-entries check removed | 1e: a refutation of X carrying Y's entries |
| A claim with no `from` closes | closes nothing with a version 5 claim, though its round names both texts |
| Only a re-sighting every claim refutes keeps the debt | keeps a fallen sighting's debt when one claim refutes the sighting again and another confirms it |
| No dismissal once the lens has left | closes a standing sighting whose lens has left the policy by a dismissal |
| The light tier not borrowed | borrows the light tier's model and fallbacks beside the other tiers' models |
| A borrowed tier's fallbacks dropped | the same |
| A borrowed tier's `accept` list ignored | borrows the light tier's accept list beside the other tiers' models |

## Fix pass on the second final rounds

On 2026-12-24 both full rounds over c3f5a43 completed with nothing blocking. The workflow's round raised one acknowledge finding, and this branch's own build raised seven advisories. Two were defects.

- Finding 7387786a727dfdcb: the reader tracked what is open by lens record. A probing run's record can hold its planner's report and its prober's report of one finding. When a claim closed the planner's and the prober's stayed open, the verifier was offered the planner's again. Before the fix the new test read `candidate: true`; it now reads false, with no candidate.
- The rest of that class: the answer's `sightings` and `open`, and the plan's `open`, named a sighting by its record alone. Each now holds the pair a claim's `from` uses, the record's ID and the finding's hash. `probed` still names a record, since probes belong to the run. Every other decision in the reader compares the sighting itself.
- Finding 0084b49609bfe99c: no test showed that the verifier's route is read at the policy commit. The code was right, so the new test passes from the start. It fails when the route is read at the change's head, and when it is read at the change's base.
- Finding bb26f76526bab56a repeats what [issue #897](https://github.com/melian-agent/melian/issues/897) builds, and adds a fallen sighting on an unchanged file. The decision now says so.

The mutation proof covers `coverage-reader.ts` over c3f5a43...9d208cb, in `2026-12-21-issue-873-fix-pass-4-mutants.json`. All 37 mutants failed their named test run alone. Each of the 3 named tests was collected alone and passed unmutated.

## Fix for a lens that left the policy in an unchanged file

The maintainer ruled on 2026-12-24, in the coordinator's session, that finding e0417a073bdb6b2c is fixed here and not in [issue #897](https://github.com/melian-agent/melian/issues/897). [The coordinator's comment](https://github.com/melian-agent/melian/pull/892#issuecomment-8050100744) records it. The entries above that leave this part to that issue are out of date.

- The reader asked the policy which lenses apply to changed files only. So a finding in any other file kept its lens for good, and an earlier judgement closed it after the lens had gone. The new test of the whole command read `candidate: true` for such a finding at fc24d55, where its twin, whose lens still applies, passed. Both pass now.
- `CoverageReader.unchangedFiles` names each file outside the change that a report sits in now, and `lensNamesByPath` reads the lenses that cover it from the policy commit. A fallen report's file is followed through renames.
- A fallen report in an unchanged file whose lens has gone now stays open too.
- The relay's check of a skipped lens reads the rows alone, which name changed files only, so it asks about no other file.

The mutation proof covers the four source files that changed and hold a mutant, over fc24d55...a186855, in `2026-12-21-issue-873-fix-pass-5-mutants.json`. Of 46 mutants, one is equivalent: the relay reads no policy of a file outside the change. The other 45 each failed their named test run alone. Each of the 13 named tests was collected alone and passed unmutated. The first run found four gaps: a check such as `guardrails` read as a lens name, and three in the step that follows a renamed file. Each has a test now, or its code is gone.
