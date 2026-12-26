# Coverage writes the plan a round acts on

Part 1 of the owed-only round for [issue #775](https://github.com/melian-agent/melian/issues/775), built for [issue #799](https://github.com/melian-agent/melian/issues/799) and stacked on [pull request #804](https://github.com/melian-agent/melian/pull/804). [The decision](../decisions-archive/2026-12-13-a-plan-names-what-it-was-computed-from.md) says what the plan names and why. The dismissal rule (R3) moved to [issue #807](https://github.com/melian-agent/melian/issues/807), by the coordinator's answer of 2026-12-13; that answer is not a ruling.

- **15e9a232d.** An account's filled skip now states its cause, so a reader can tell a lens that owed nothing from one that failed to run. The account payload is version 3. A version 2 account, from a fixture `main`'s own build wrote, still reads.
- **18b5a71e4.** A lens whose floor for a file is `skip` owes that file nothing, and each coverage row names the level it is owed at.
- **601256370.** Merge bases are counted with grafts off, as replacement refs already were.
- **67d932c0a.** `melian coverage --records git:<remote>` reads the shared records from that remote's `melian/state` branch and pushes nothing.
- **a41a72ae8.** `melian coverage --plan <file>` writes the answer as a plan in canonical JSON, refuses a file that exists, and writes nothing when the head shares no history with its base.
- **46b05d1b7** and **a8ca56a2d.** The R3 decision left this branch, and the design, the plan and the skills say what `--plan` and `--records git:` give.
- **1e38c5b15.** The CLI's usage lists both options, and two tests expect a row's level and a skip's cause.
- **488ffab4b**, **5462534c1** and **9872deae9.** Tests for the mutants that survived the first run.

The inventory is [2026-12-13-issue-799-mutants.json](2026-12-13-issue-799-mutants.json), from `melian mutants list f95fd6e5a...HEAD` at 9872deae9. Ten changed files guard trust or durability. Seven carry mutants and are named with `--claims-in`:

- `cli/src`: `coverage.ts` and `main.ts`.
- `core/src`: `changeset.ts` and `record-payloads.ts`.
- `pipeline/src`: `coverage-reader.ts` and `review-records.ts`.
- `state-git/src`: `git-record-store.ts`.

The other three carry none: `policy-digest.ts` changed a type and passes a value straight on, and `record-relay.ts` and `recorded-round.ts` changed only type annotations.

It claims all 210 mutants in those files:

- 191 killed by an existing test;
- 13 killed by a new test;
- 6 equivalent, each with its reason.

A scratch runner applied each mutant at a8ca56a2d, checked the source text it replaced, and ran its named test alone, which passed unmutated first and collected exactly one test. 191 were killed there. Seven `main.ts` mutants were rerun at 5462534c1, because the only test that failed for them was one that also failed unmutated. The 13 new-test kills were run by hand at the commit that added each test. Only `main.ts` source changed after a8ca56a2d, by two usage lines, and each of its 51 rows was checked against the moved source text.

## The first own-build round

Melian's own build reviewed the branch over the parent's head, `bf7417498`, at `7fd9ae91b`: 22.6 minutes, $22.95, four acknowledge findings and no block. Each fix began with a test:

- `Changeset.resolve` found a three-dot range's base with a grafts file applied, while the merge-base count did not, so a grafts file could give the plan an empty diff. The test failed on the base it resolved, and passes now that the resolve runs with no grafts file. A second test pins replace refs off for both reads.
- The plan decision said a plan holds no file text. A candidate's finding carries its snippets, and the decision now says so.
- A plan test now names the policy's commit, tier and floor where the policy is the base branch's tip. It fails on each of the three mutants the round named.
- A plan test now names the verifications that confirmed one finding and refuted another. It waits on the reader reading verification payload version 5, which [pull request #804](https://github.com/melian-agent/melian/pull/804) owes; with that read patched in for the run, it passes, and it fails with either list emptied.

[The fix pass's inventory](2026-12-13-issue-799-fix-mutants.json) lists the three mutants of the resolve's change: two killed by the new test, run by hand, and one equivalent, since an empty grafts path also turns grafts off.

## The second fix pass

The second round of reviews, at `f97ed0f64`, raised a P2 in the review of record, a block and five acknowledges in the Actions round, five acknowledges in the own-build round, and one Codex finding. The coordinator chose the approach for each. Each fix began with a failing test.

- An account could fill a check that one of its round's records already held, so the filled entry chose which of the two the tier's skips read. Both readers now refuse it: the relay with the code `filledRecorded`, and a recorded round's reader with a refusal of its own. A review fills only what no record holds, so no honest round is refused.
- `melian coverage --plan` refuses a two-dot range, which names no merge base to check, by the maintainer's ruling of 2026-12-13 in the coordinator's session. The message names the three-dot form.
- `--plan` refuses a path inside the checkout, compared after both sides resolve their links, so a committed link that leads outside still counts as inside.
- The plan decision now says the reader also refuses another policy commit, tier or floor, and that a pair whose floor is `skip` stays with triage in an owed-only round.

These read an account's `filled` entries, and each is tested against every kind of record a filled entry could contradict: a check record, a lens record's check, a verification record's check, and another filled entry. The third pass below changed how a filled lens entry is compared, after this rule refused honest rounds.

- The relay's facts and a recorded round's reader read each entry's cause; both now refuse a contradiction.
- The relay's list of check names reads names only, for the other-check rule.
- The payload's version check, the writer in `review-records.ts` and the producer, `TierAccount.filled`, write or validate entries and read no record beside them. The producer fills only names no record holds.

[The pass's inventory](2026-12-13-issue-799-fix2-mutants.json) claims all 50 mutants of `record-relay.ts`, `recorded-round.ts` and `coverage.ts` over `b367b29ae...d9e4fe224`:

- 46 killed by an existing test;
- 2 killed by a new test, run by hand at the commit that added it;
- 2 equivalent, each with its reason.

A scratch runner applied 39 at `072e13a1d` and 11 at `d9e4fe224`, where a cut operand had moved line 140's columns, checked the text each replaced, and ran its named test alone, which passed unmutated first and collected exactly one test. One kill was run by hand, since the runner named its test wrongly.

## The third fix pass

The third round of reviews, at `fe118f164`, found that the second pass's rule refused honest rounds. Two folder variants of a lens share its name. So a round that ran one variant and filled another, refused by the plan or skipped by triage, read as filling a check its lens record held. `main`'s exporter already wrote such rounds. The coordinator chose each approach; none of these is a ruling.

- **7007aecdd.** A filled entry contradicts a record only when it names the same check by `checkIdentity`: the whole check for a lens, its absent and null fields left out, and the name for any other check. The exporter and both readers call that one function. New tests export a round in which the plan refused one variant and one in which triage skipped it, and both readers take each. A reopen test reads both shapes from a fixture `main`'s own build wrote at `f53409718`. Of the readers' cases, "a lens record's check" became "a lens record's check, field for field", and "another filled entry" now repeats a check other than a lens. The writer drops filled entries that are identical, so two lens entries can match only if a writer other than Melian's wrote them.
- **e4fa83257.** The exporter fills a check only when no record's identity matches, the readers' own rule. Before, it counted how many records carried each lens check, so a second variant identical to one with a record was filled, and both readers then refused the round. `checkIdentity` reuses `sortedJson`, which this file already had, in place of a second copy.
- **abf76f8b7.** `--records git:<remote>` hands the name to `git remote get-url` after `--`, so git decides which names a remote may have and never reads one as an option. A name such as `team/shared` now works. The usage check refuses only an empty name.
- **2d989caa9** and **958a0ca10.** `--plan` refuses a path when its spelling, or its existing folder's real path, lies inside the checkout's real root. New tests name the checkout through the caller's own link, and a folder that does not exist yet.
- **a641458bb.** A coverage-reader test now gives each candidate different sightings, so it fails when a candidate takes another's.

These write or read an account's `filled` entries:

- The exporter in `review.ts` writes them; the plan and triage export tests cover it, and `recorded-round.test.ts`'s escalation test covers a lens record with no check.
- `ReviewRecords.account` writes them in the decided shape and drops identical ones; `review-records-export.test.ts` covers the shape, and no test plants two identical entries for it to drop.
- The payload's version check in core validates their order, status, cause and version; `review-payloads.test.ts` covers it.
- `RelayBatch` refuses a filled entry that matches a record or another entry, and reads each entry's cause for the tier's facts; `record-relay.test.ts`'s cases and the export tests cover it.
- `RecordedRound` refuses the same, then reads the entries as checks; `recorded-round.test.ts`'s cases, the export tests and the reopen test cover it.

[The pass's inventory](2026-12-13-issue-799-fix3-mutants.json) claims all 85 mutants of `coverage.ts`, `main.ts`, `record-relay.ts`, `recorded-round.ts`, `review-records.ts` and `review.ts` over `fe118f164...958a0ca10`:

- 79 killed by an existing test;
- 2 killed by a new test, run by hand at the commit that added it;
- 4 equivalent, each with its reason.

A scratch runner applied the mutants of the four unchanged files at `7007aecdd`, and those of `review.ts` and `review-records.ts` at `958a0ca10`. It checked the text each replaced and ran its named test alone, which passed unmutated first and collected exactly one test. Three kills came from tests outside the runner's list, found by running the whole relay and round files, and were then run alone the same way.


## The fourth fix pass

The rounds on `a5cf2e013` raised three missing tests and two new shapes of plan path. The coordinator chose the work on 2026-12-14, in its messages to the builder's session; none of it is a ruling.

- `a651d11e8`: the tests that a read of `melian/state` pushes nothing now watch for an attempt to push. A push of the tip just read leaves the tip in place, so the old tests passed with one inserted into `GitRecordStore.read`; the new ones fail.
- `23e0db70a`: each reader takes a filled lens variant that differs from a record's check only in its version, or only in its level. All four cases fail with both fields dropped from `checkIdentity`. Records keep a reason only when it is a record code and store any other text as `withheld`, so two free-text reasons are one check by design, and no case tests them.
- `9785b7ee3`: the same lens file in two folders loads with a version each, and `Lens.load` returns no two lenses of one name and version. It fails with `scope` dropped from `versioned`.
- `f6d63ee17`: the decision and the usage text say a plan path must lie outside any checkout, reached through no link a checkout holds, from a process that has run no head code. Melian refuses the plain cases and promises nothing more. The two shapes the rounds found are known limits.

That last test is why two findings are unreachable through a review. A lens's version hashes its scope, so two lens checks share a key only when they come from one loaded lens, and a review adjudicates one check for each. A probe loaded one `LENS.md` from two folders at versions `961beaa67787` and `0a6a40545ccf`. So no review gives two identical lens checks that a count and a set would fill differently (finding 857030b966167c6e). Nor does it give two checks that differ in their raw reasons but match once stored, which the exporter would fill and the readers refuse. `e4fa83257` made the exporter agree with the readers without changing an outcome, and stays.

This pass changes no source, so it owes no mutation inventory.

## The fifth fix pass

The rounds on `b4cea0911` found a further disagreement between the two readers of an account's `filled` entries, which the coordinator sent to an independent review of the rule on 2026-12-14. This pass writes no code for it. It adds the tests the coordinator chose, each run with its guard removed:

- `3cd9f29bb`: the account writer keeps each skip cause a filled entry states. It fails with `covered` written as no cause.
- `3428a1596`: the relay reads a mutation skip's cause from a filled entry alone. It fails, with `otherSkips`, when the relay drops the cause from filled entries.
- `fc4fa33e8`: the verdict a stored round gives keeps a filled skip's `triage` cause. It fails when the round reader drops the cause.
- `e6cd2b3da`: coverage reads the remote a name with a slash names. The other remote now holds no records, so a read of the name's last part covers nothing and the test fails; the old test passed either way.

This pass changes no source, so it owes no mutation inventory.

## The sixth fix pass

[The independent review of the rule](https://github.com/melian-agent/melian/pull/808#issuecomment-7684733091) found that comparing a filled entry with a record could not close the class: three parties compared them, each from its own form of the check, and a forged account that left a static check's record out and filled the check in its place passed both readers. The coordinator chose the review's two rules on 2026-12-14, recorded in [the amendment](../decisions-archive/2026-12-14-an-account-fills-only-what-the-review-fills.md). Each test below failed first on the head before its fix:

- `857f660ac`: leave by cause holds only when every record of a check grants it. Six tier-account tests failed before the fix: a timeout record beside a record with no production lines, in either order, and a covered skip beside a triage skip of one lens, in either order. A new relay test found the forgery live before the fix: two `static.mutation` records, one timed out and one with no production lines, took leave with no filled entry at all. The relay now refuses it with `tierAccount`, in either order of the records' keys.
- `2ac695b6a`: an account of payload version 3 fills only `lens.*`, `decisions.*` and `verifier`. The core payload check refuses any other name, so both readers refuse a forged account that fills `static.mutation` in place of its record; before the fix, each took it. No payload version changes: no honest writer of version 3 filled a static check, and the only fixtures that fill one are version 1, under their own schema branch.
- `95bbc09ed`: both readers' comparison of a filled entry with a record is gone, with the relay's `filledRecorded` code. The exporter keeps its comparison. Tests rewritten: each reader's cases for a lens record's exact copy, a verifier record's check and a repeated question now take the round, since a repeat changes no skip; the case of a check record moved to the forgery tests, which expect an invalid record. The test from `3428a1596`, which read a mutation skip's cause from a filled entry alone, became the forgery test, since such an entry is now refused. The cause tests from `3cd9f29bb` and the withheld-text tests fill lens and question checks instead of static ones.
- `6b7498cfa`: both readers give one answer on a capped lens's exact copy, in either order; with the old relay guard restored, both cases fail with `filledRecorded`. The exported variant rounds read alike in reverse order and from fresh copies, and the plan-refused export holds its account's filled entries whole: exactly the refused variant.

Not in this pass: the shared-round reader takes `allowSkip` on the account's word, which [issue #810](https://github.com/melian-agent/melian/issues/810) holds.
- `408bef396`: the covered leave reads one condition. The filter before it chose nothing the condition did not, and its two mutants survived every test, so it went rather than stand as equivalent.

The pass's inventory, [2026-12-14-issue-799-fix6-mutants.json](2026-12-14-issue-799-fix6-mutants.json), covers `8eefe0ca7...408bef396`, with claims in `tier-account.ts` and `record-payloads.ts`; the two readers' files only lost code, so no mutant falls in them. Every one of the 52 generated mutants was run by hand against its named test alone, which passed unmutated first: 52 failed, 30 to an existing test and 22 to a test this pass added. Of a first run, two survived, both on the filter the refactor removed.

## The seventh pass

The maintainer answered the pull request's open points on 2026-12-15, in the coordinator's session, as [recorded on the pull request](https://github.com/melian-agent/melian/pull/808#issuecomment-7722633008).

- [The decision](../decisions-archive/2026-12-15-a-git-record-store-needs-writer-trust-written-out.md) amends the shared-record decision: a `git:` record store needs `trust.writers: true` written out, as the code already requires. It answers finding 7d226852e5167b66.
- Two tests close the round's test gaps. In `packages/cli/test/coverage-plan-race.test.ts`, another run's plan lands as this run starts its write, and this run must refuse and leave that plan intact (finding 7357e2febafd0745). In `packages/state-git/test/fetch.test.ts`, the branch moves during a read, and the read must name the commit its records came from (finding ab0c5c39bb94b3c1). Each fails on the mutant its finding describes: a check followed by a plain write, and a commit taken from a second fetch. Both mutants were run by hand, and both source files were restored and checked with `cmp`.
- The stored-round reader's unchecked `allowSkip` (finding 82460b49d7ca26c4) stays with [issue #810](https://github.com/melian-agent/melian/issues/810).

## The eighth pass

The coordinator set this pass's approach on 2026-12-15, in its message to the builder's session; these are choices of approach, not rulings.

- Each plan row names its lens's version beside its name (finding 0dc933ac31b53c03). A file moved between folders is covered by two variants of one lens, and before this their rows differed only in whether they were owed. The new test in `packages/pipeline/test/coverage-reader.test.ts` gives one variant a covering record and leaves the other owed; it failed on the head before the fix, with no version on either row, and passes after. The plan's `v` stays 1, since no plan was ever read. The row joins [the identity guideline](../guidelines/identity.md).
- The refusal of an existing plan path now tells the caller to delete the file or name another path, so a partial plan a stopped run left is no dead end (finding ae6dd45f7a2731a2). The decision names the partial plan as a known limit, with no new mechanism. The test in `packages/cli/test/coverage.test.ts` failed on the old message and passes on the new.
- The exporter's whole-check identity for lenses has tests of its own (finding 539cfd2aafbf1e76). In `packages/pipeline/test/review-records.test.ts`, two failed variants differing only by version, and two differing only by level, get different identities. In `packages/pipeline/test/plan.test.ts`, the plan refuses one variant and the other exhausts its tier, so both fail, and the account fills the refused one alone. The finding's mutant, an identity of name and status only, fails all three; the source was restored and checked with `git diff`.
- `melian coverage --records git:<remote>` has its own refusal test for a base that leaves `trust.writers` unset or sets it false (finding ded8e148426f4f4f): the command fails, never opens the store and writes no plan. The finding's mutant, a `git:` exemption from the trust check, fails both cases.

The pass's inventory, [2026-12-15-issue-799-fix8-mutants.json](2026-12-15-issue-799-fix8-mutants.json), covers `d030cfb91...637ed8f13`, with claims in `coverage.ts`. It names no claims in `coverage-reader.ts`, whose one new field carries no mutant; its test failed on the head without the field, as above. All four generated mutants, on the refusal of an existing plan path, were run by hand at 637ed8f13 against their named test alone, which passed unmutated first: four failed. Two more are string literals the configuration ignores.
