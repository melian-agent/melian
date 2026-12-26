# A fix is checked by a verifier and a second read

[Issue #895](https://github.com/melian-agent/melian/issues/895), stacked on [pull request #937](https://github.com/melian-agent/melian/pull/937). It serves promises 6 and 7 of [the promises page](../promises.md): a fix is checked, not assumed, and a pull request can pass again once its findings are fixed.

- The coverage reader closes a finding whose code changed once the verifier says the problem is gone and its lens has read the file again without reporting it. The lens's own "fixed" answer, which nothing wrote, is no longer read.
- Every open finding is a candidate at each new commit. A plan is version 4, whose candidates name the answers they have had.
- The verifier is shown what changed since and its earlier answers. A "gone" must name each earlier "still there" and what changed since it. Verification tasks are version 9.
- `melian coverage` and a review that is not reviewed say what an open finding waits for, and the command that ends it.
- [The decision](../decisions/2026-12-26-a-verifier-and-a-second-read-check-a-fix.md) gives the rule.

Whole reviews on a real repository, with a scripted model, found three defects before any reviewer did:

- A renamed file read as an undone change, so its finding closed with nobody asked.
- A fix in a new file read as unchanged, so an honest "gone" was refused.
- A round that carried an earlier answer failed to write its record.

Two older tests changed meaning. A confirmation by an earlier verifier must now be named by a refutation, where it was ignored before. A finding whose code changed is asked about again, where it waited for a revert.

## The first reviews

Both ran on `a265217fa`: a full round with this branch's build, and [the review of record](https://github.com/melian-agent/melian/pull/939#issuecomment-8083351699), which would have blocked. [The report](https://github.com/melian-agent/melian/pull/939#issuecomment-8083351937) lists every finding. Each fix began with a test that failed for the reported reason. What changed in the rule:

- No silent rerun ends a finding its lens still reports in the code as it is. The test is `CountedRecords.silentOn`, written to the rule and signature [pull request #929](https://github.com/melian-agent/melian/pull/929) gives it, so the two merge as one.
- A second read counts at any commit whose code is the same, so one cut short no longer leaves a finding open for good.
- Only a line git says changed counts, and only one the verifier names as its cause. A line beside a change, or in a file only moved or copied, does not.
- A change is undone only when no file the finding cites holds one.
- A finding whose file left its lens's reach is asked about, at the coordinator's request.
- A dismissed finding an edit reopened is named. Ending it is left to [issue #889](https://github.com/melian-agent/melian/issues/889).

## The second full round

It ran on `ba57075d2` with this branch's build: nothing blocking, seven to acknowledge.

- A change to a file only an earlier answer rested on no longer lets a "gone" through. The answer must name what changed there.
- The bar on a changeset that holds a lens record before version 4 is back. It is the maintainer's ruling, and the first build dropped it.
- The commands a review suggests quote their target, and a dismissal names the store it must reach.

## The round on those fixes, and one question settled

A round on `ba57075d2...2fd8ef467` found nothing blocking and ten to acknowledge. Seven were one class, for the third time: which lines of a file are new since an earlier answer. So it was raised as a design question, as AGENTS.md's Converging section says. The coordinator proposed git's moved-line detection, and core's `NewLines` reads it. It replaces three tests of the builder's and leaves `LineMap` and `RegionMaps` as `main` has them.

The bar on old records now also holds for a finding in a file no lens reads. `report_verdict` asks of each report what the coverage reader asks, so it takes no verdict that would close only some of them.

## The rounds after that

- A round on `2fd8ef467...0e7f01498`: nothing blocking, fifteen to acknowledge, most of them two faults in how `NewLines` read git's output. Both were fixed. The mutation proof then showed which of its guards, and of `changes-since.ts`'s, could never matter, and they went.
- A full round on `6f6317d3b`, with `main` and [pull request #937](https://github.com/melian-agent/melian/pull/937) in it: nothing blocking, five to acknowledge. A file that only moved no longer counts as changed code, or a push that moved it would let a "gone" through that names nothing. An unanswered report of planted text stops every fix check, as the maintainer's ruling "847 injection changeset" says; only the half about old records had been kept. The verifier is told when git cannot say what changed, where it had been told nothing did.
- A round on those fixes, and one on the fix for its three findings: nothing blocking. They pulled apart. Where git cannot say what moved, one answer let an author hide a move, and the other kept an honest fix open for ever. So the question went. A changed file no longer answers a "still there" at all: the verifier must name a new line, or a line the finding cites must have been deleted since. The coordinator chose both halves. `ChangedLines` in core, once `NewLines`, says both from one diff. The one exception, a clone that lacks the old commit, is in the decision.
- The coordinator's correction to the silent-rerun rule, shared with [pull request #929](https://github.com/melian-agent/melian/pull/929): a report counts though no round names its run, and a silence only from a run a complete round names. After a force push, a report whose own entries match the code as it is counts too, though git no longer holds its commit.
- A full round with the branch's own build and the `melian round` workflow's, both on `432b51721`, where the whole gate and CI had passed: nothing blocking, eight to acknowledge in each. Both found that a change to `main`'s copy of a file alone read as an edit after a force push. Git now gets what is left of the 60 seconds, not only a check before it starts. A quick report counts as settled only when a round names the careful run beside it. Four rules the code already kept had no test that could fail; each has one now. A finding held back by unanswered planted text says so.
- A round on each of the two parts of that batch: nothing blocking, four to acknowledge. After a force push, only a file's content now counts as an edit, not its mode or its return. One simplification had gone too far, so a git that cannot answer fails the read again, and a test holds it.

## Taking in the dismissal reader

[Pull request #929](https://github.com/melian-agent/melian/pull/929) rebuilt how a dismissal closes a report, in the same places of the coverage reader. Its `CountedRecords.silentOn` replaced this change's copy whole, with the half that asks who reported the finding named `reportedOn`, since the answer says which of the two a finding waits on. Its seven tests of that rule sat in the suite this change removes, so they moved to one of their own. Where both rules meet, a person's dismissal comes first, and a verifier's "still there" leaves the lens's read owed while a dismissal waits for it. Neither side alone had that case. Planted text a person called a false alarm, in a file no lens reads again, is closed, as [pull request #929](https://github.com/melian-agent/melian/pull/929) has it.

The whole gate passed on that merge, at `b5346f768`. A round on this change over [pull request #929](https://github.com/melian-agent/melian/pull/929)'s head found nothing blocking and four to acknowledge. The verifier was shown a cited file that only moved as deleted. Two ways of asking git where it went each missed some moves in the rounds after, so it is told that such a file may only have moved, and to look for its code. A fallen report no longer settles as advice, a guard the merge had loosened. The other showed that a push which moves a file out of its lens's reach also makes a new import line, which a mistaken verifier could name. The coordinator withdrew its choice, so such a finding waits for a person again, as on `main`.

The mutation proof of `coverage-reader.ts` ran on the merged code, half of it by another builder. My half left 24 of 263 mutants alive. Most showed a rule with no test, such as an answer about several reports at once, or a read made before another cited file changed. Those have tests now. The rest showed code that could not matter, which is gone: the lines of a report a verifier judged at another revision are no longer looked up, since nothing reads them. A finding held by planted text says so only where its lens still reads the file, and otherwise says that undoing the change ends it.

`main` then brought [pull request #929](https://github.com/melian-agent/melian/pull/929), at the head already taken in, and [pull request #938](https://github.com/melian-agent/melian/pull/938), after which no git command reads a repository's `.gitattributes`. The two diffs of this change follow it, through `withoutAttributes`, so `ChangedLines` no longer takes a commit to read them from.

The one full round after both merges, by the `melian round` workflow at `2bfb4d56b`, found nothing blocking and set `melian/review` to `success`. The whole gate passed there too. Its six findings to acknowledge are fixed. The lookups of the trees earlier runs read, and of the commits earlier answers were given at, now get what is left of the 60 seconds. Before, the clock was only looked at as each began. A commit git had no time to look for is not called lacking. `GIT_DIFF_OPTS` in the environment no longer reaches any git command, since it outranks the context lines a diff names. Three guards had no test that could fail: a cited path read as itself and not as a pattern, one comparison for each two commits, and a refutation held to every earlier answer and not the first alone.

## The mutation proof

[The inventory](2026-12-26-issue-895-check-a-fix-mutants.json) covers each file this change guards trust or durability with: 979 mutants, 958 killed by one named test each and 21 that cannot matter, each with its reason. Every kill was run by hand. The test ran alone, passed without the mutant and failed with it. Most ran at `2bfb4d56b`, the head of the full round, and those a later fix touched ran again at `2a0a6f46f`, `1894c62c4`, `e3c9f87bd` or `7158ef822`. A kill was carried to a later head only where git maps its lines there and their text is unchanged. Another builder found the tests for half of `coverage-reader.ts` and `settled-round.ts`, and drafted 15 that were missing. `packages/core/src/git.ts` lists no mutant, since it sends signals; its one new line has a test.
