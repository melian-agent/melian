`melian dismiss` now asks why a finding does not stand: `--kind` takes `false-positive`, `wont-fix` or `mitigated-elsewhere`, and `--mitigated-by` names the files that mitigate it. A dismissal record of payload version 2 states the kind, those files, and the tree entries of every file the finding cites and of each mitigating file, and supersedes only a dismissal of the same finding with equal cited entries. It is the first of [issue #732](https://github.com/melian-agent/melian/issues/732)'s pull requests, for [issue #756](https://github.com/melian-agent/melian/issues/756), by [the decision that delta review is computed from records](../decisions-archive/2026-12-11-delta-review-computed-from-records.md). The findings document moves to version 15.

The pull request first also withdrew a dismissal, with `melian dismiss --withdraw`. That command decided from this machine's history of the finding, and its two review rounds each found another case where that history and the shared records disagree. The coordinator took it out of this pull request; [issue #760](https://github.com/melian-agent/melian/issues/760) brings it back, deciding from the record set. The removed work is at df6b7b875.

Round 3 raised twelve findings to acknowledge. Two fixes and two tests came from them, each test failing first:

- A dismissal's reply key, `dismissalVersion`, now covers the kind and mitigating paths, so a GitHub thread is answered again when only those change. A dismissal with no kind keeps the key main gave it (f489f8a05).
- A dismissal with no kind supersedes only another with no kind, so it cannot end a version 2 dismissal made at another state (0e572c96f).
- The decision says it amends the dismissal decision's command, and how an old invocation fails (988d71d27).
- A kinded dismissal's record holds the entries of every file its finding cites (05ebd5c5f). A link lapses when only the mitigating files or an entry change (33335afb5).

Three findings about the local lifecycle are left to the reader's pull request, as cases on [issue #757](https://github.com/melian-agent/melian/issues/757#issuecomment-7619606220). One about non-UTF-8 names joins [issue #755](https://github.com/melian-agent/melian/issues/755#issuecomment-7619606660).

The mutation inventory is [2026-12-11-issue-756-dismissal-kinds-mutants.json](2026-12-11-issue-756-dismissal-kinds-mutants.json), enumerated at 9b4418948 over the files that guard trust or durability. Of 337 mutants that owe a claim, 330 are killed by a named test, each run alone, passing unmutated and failing mutated, at 9b4418948 or at an earlier head whose mutated line is unchanged since; 7 are equivalent, with the reason in the row. Two tests were added for this proof: a kinded dismissal of an unreviewed revision is refused as not reviewed, and a missing mitigating file names its field (36bcedcf0).

The withdrawal had moved the tail of `recordDismissal` into a helper it shared. With the withdrawal gone, that tail is back inline as main has it (9b4418948), so 23 mutants in code main already holds leave this pull request's diff. Main leaves them untested; [issue #761](https://github.com/melian-agent/melian/issues/761) lists them. The extraction returns with the withdrawal.

Round 4 raised twelve findings to acknowledge. Six were fixed here, each test failing first where one could fail:

- The guidelines said a dismissal supersedes another of the same finding; they now say a kinded one supersedes only a kinded one with equal cited entries, whatever its kind and mitigating files (85683141d). A test holds that rule (12dded4c5).
- A record that names a mitigating file absent at its head, or a directory there, is refused (e8cb83a1b).
- A mitigating file's name shows its bidirectional controls as escapes wherever a dismissal is said on GitHub (51c1f0f43).
- `--mitigated-by` keeps every file it is given, sorted and without repeats; a test now names three (5320f1d66).
- The verdict document moves to version 18, rounds to 5 and the published document to 12, each with a migration that reads the older version unchanged, so a build of main refuses a store this one wrote rather than meet a dismissal's kind in a finding it holds (10c63121a). Two fixtures main's own code wrote at cd578afb0 reopen each document unchanged: `stored-main-v17`, and `stored-main-v17-walkthrough`, which holds a walkthrough by request key (429ddabb0).

The four findings on readers of a dismissal's entries joined [issue #757](https://github.com/melian-agent/melian/issues/757#issuecomment-7636844616). The non-UTF-8 lookup, and a note that the bidirectional case existed, joined [issue #755](https://github.com/melian-agent/melian/issues/755#issuecomment-7636844159).

The second inventory is [2026-12-11-issue-756-round-4-fixes-mutants.json](2026-12-11-issue-756-round-4-fixes-mutants.json), over 7658af95e to the fixture commit. All 17 mutants that owe a claim are killed by a named test, each run alone, passing unmutated and failing mutated. The version bumps in `rounds.ts` and `publish.ts` change only a number, which yields no mutant; the reopen tests fail without them.
