Lens and verification records now state what their runs were shown and what each finding rests on, for [issue #757](https://github.com/melian-agent/melian/issues/757), the second of [issue #732](https://github.com/melian-agent/melian/issues/732)'s pull requests under [the decision that delta review is computed from records](../decisions-archive/2026-12-11-delta-review-computed-from-records.md). No reader reads the new fields yet; [issue #762](https://github.com/melian-agent/melian/issues/762) adds the reader.

- A verification record of payload version 4 holds `cited` on each claim: the base and head entries of every path `FindingCitation.from` lists for the claim's finding (2f9c11b5a).
- A lens record of payload version 4 holds `cited` on each sighting, and the payload check refuses a sighting without it (348483c69).
- A lens record of payload version 4 holds `delivery`: the coverage version, the number of merge bases, and each file the run's prompt carried whole or `read_diff` delivered any row of, with its entries, a hash of its diff rows, whether the run saw every row, and its policy digest for the lens. A run an older Melian created states `null` (7bdcd3c74).
- `test/fixtures/records-v3-main/`, recorded by main at `7b247773f`, reopens a version 3 lens and verification record (d56d2e782).
- Two tests owed from [pull request #758](https://github.com/melian-agent/melian/pull/758): a dismissal's identity moves when only a mitigating entry changes (77cd8f1b5), and supersession compares whole cited entries (56c171004).

The early lens export took one pass and stopped when the lens task ended. A pass that read the outcomes just before the last lens ended then exported nothing for it. Stating the delivery made each pass slower, and `probing-level.test.ts`'s "reminds a planner that recorded no plan once" test failed: one lens record where two were expected. The loop now takes one more pass after the task ends (7bdcd3c74). That test fails with the old check and passes with the new one.

The mutation inventory is [2026-12-12-issue-757-records-state-reads-mutants.json](2026-12-12-issue-757-records-state-reads-mutants.json), enumerated at d0efa18dd over the files that guard trust or durability. It claims 226 mutants: 206 killed by an existing test, 8 by a new one, and 12 equivalent, each with its reason.

- The first run, at 7bdcd3c74, ran each of 229 mutants against its named test alone, unmutated first: 207 killed and 22 survived.
- Five survivors were a delivery's coverage-version bound, a record that states no delivery, and three guards on a file's stated entries. Two tests now kill them (1f507388f, with a type fix in b638bf5cb).
- Two catches in `review.ts` skipped a record when git failed, and let any other failure through untested. They now share one catch, and a test proves a failure other than git ends the review (d0efa18dd).
- A run that reads the diff of a file its lens does not review states no policy for it; a test now proves it (d0efa18dd).
- The mutants these commits moved were run again at d0efa18dd: 7 killed, none survived. The rest carry their result from 7bdcd3c74 by git's zero-context line map, with the source text unchanged.
- Twelve survivors are equivalent. Five change a path comparison only where V8's sort cannot tell, since it reads only whether a comparison is below zero. Four guard a state no review reaches: a missing findings document, twice, which the review's first commit writes; a missing `melian.lens` document, which each conversation's creating commit writes; and a verification result without its check, which the code always sets beside it. Three change a value in a way no reader can see: an empty read run, a seed filed under no claim's key, and a sort of paths already in order.

## The fix pass after the first reviews

Codex's adversarial review found nothing at 38a3473d4. The review of record and round [48927617112](https://github.com/melian-agent/melian/actions/runs/48927617112) raised these, each fixed from a test that failed first:

- A payload check accepted any text as a shown file's `rows` or `policy`. A test now refuses each unless it is a sha256 (f4323e598).
- Nothing tested the number of merge bases a delivery states. A test of a criss-cross history now expects two (d6cbd2a43).
- The test of a run's delivery read `rows` only as a hash of some shape. It now asserts the hash of the exact rows the run was shown (6d1070679).
- The test that a failure other than git ends the review passed with either catch removed. It is now one case per record, and each fails with its own catch removed (f9b004fb6).

The review of record found that a sighting citing a changed file git names by bytes stated the entries of a literal file that spelt its percent-encoded path. The round found the same collision in `delivery`. Two commits answered with `null`. [Pull request #764](https://github.com/melian-agent/melian/pull/764) then landed on main: it refuses a change whose changed files have unsafe names before any lens runs. After merging main, no review reaches either `null`. A finding cites a file only by evidence Melian read at that exact path, and `cited` takes entries by the same path, so it names the file the finding read. A test now proves it beside an unchanged file whose name git gives by bytes. This pass removed both `null`s, their tests, and the delivery guard on a shown file with no entries, which the earlier inventory's claims covered and no review now reaches.

The round's other design finding, that a policy digest is keyed by lens name alone, is left to a follow-up issue, by the coordinator's choice.

## The second fix pass

Round [48934367250](https://github.com/melian-agent/melian/actions/runs/48934367250) on 762355e24 raised two findings in this pull request's own code, each fixed from a test that failed first:

- The change facts were cached with their failure, so a passing git failure in an early lens export left the final export with no lens records. The cache now drops a failed read (3009eadd1). Its test failed at 00b84a0ed with no decided lens record, and passes after. The test kills all three mutants `melian mutants list 00b84a0ed...3009eadd1` gives for `review.ts`: `&&=` for `??=`, the emptied array and the emptied `catch` block. Each ran against that test alone, after it passed unmutated.
- No test exported a verification record for a finding whose claims were all refuted. A test now asserts each refuted claim's cited entries (00b84a0ed). With `...(verdict.refuted ?? [])` deleted it fails with a `TypeError`, as the round said, and it passes on the source.

The round's two policy-digest findings are [issue #770](https://github.com/melian-agent/melian/issues/770)'s.

