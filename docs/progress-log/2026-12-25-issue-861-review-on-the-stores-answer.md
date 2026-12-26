# A review on the store's answer decides as a later reader does

[Issue #861](https://github.com/melian-agent/melian/issues/861), with [issue #862](https://github.com/melian-agent/melian/issues/862). [The decision](../decisions/2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md) says what decides such a review and why.

- The coverage reader settles each report alone, and `settled-round.ts` holds the one rule that turns settled reports into findings. The review with `--owed-from` and `RecordedRound` both call it.
- Such a review makes its records before its verdict, reads them beside the store's, and decides from that answer. It is not reviewed while a file is owed, a report is open, or a check in its records did not run.
- The adjudication task is version 10 and carries what the answer settled. A version 9 task reopens from a fixture version 9 wrote.
- A dismissal filed under another finding than its own sighting's is skipped, and the output counts how many were.
- **A removed lens's findings are advice**, by the maintainer's ruling of 26 December 2026, his time. The reader asks the policy's commit which lenses its tier still has, in any folder. The older test, that no lens of the name covers the file now, is one a push can make true by moving the file. Failing first: two tests in `basis-round.test.ts` read `error` where the ruling says `success`.
- **A confirmed fix check** closes a report, by [pull request #902](https://github.com/melian-agent/melian/pull/902). Its claim is filed under the report that answered the check, so the verdict read the closed report as never judged. Each claim is now read as its own report's. The test fails without that.
- Of [issue #862](https://github.com/melian-agent/melian/issues/862)'s three parts, the maintainer's ruling of 2026-12-20, "805 drop fresh probes", removed the first. "Removed lens advises" replaced the second. The third, publishing an earlier round's finding once, needed a test and no code.
- Two gaps stay. A finding only an earlier round reported cannot be dismissed on this host until [issue #889](https://github.com/melian-agent/melian/issues/889). A probing finding no verifier can judge reads not reviewed until [issue #865](https://github.com/melian-agent/melian/issues/865)'s check, a dismissal, or an edit ends it.
- **The first reviews' fixes.** Six reviews ran on `8cd143e8f`.
  - `melian dismiss` no longer decides such a round, by the coordinator's choice of 26 December 2026.
  - Two verifiers who disagree on severity were settled by which record's hash sorted first. The stricter now counts.
  - An unanswered report of planted text passed when no lens owed a file. It now stops the round there too, and shows as live whatever else was said of it.
  - A misfiled dismissal took away the valid one it named. It no longer does.
  - `melian findings` said a fixed finding was live again after a push. It no longer does.
- **The second full round's fixes**, for the round on `81b4cd979`.
  - A push that moved a file out of its lens's reach, and changed a second file whose version of the lens has no verifier, turned a blocking finding into advice and dropped it. `main` had this too. Such a finding now stays open. The first fix dropped it once its lines changed too, so a report a verifier ever judged is no advice once its lens has left its file, whatever changes after. Where the lens still covers the file, its setting decides, as before.
  - A review that runs no lens could replace the work of another review that had joined the same finished lens run. It now stands down.
  - `melian dismiss` read the verdict again after its commit, and could crash if another review had just replaced it.
  - The review index repeats the adjudication's input, so an older build sharing the store could decide such a round again and lose what earlier rounds reported. The index is version 5, which that build refuses.
- **A test that failed on and off**, from [issue #870](https://github.com/melian-agent/melian/issues/870)'s work, dropped a commit while git's own maintenance could still pack it. With maintenance beside it the commit survived 7 of 60 runs, and none without. The fixture turns maintenance off.
- `npm run check` passed on `8637e5daf`, with every fix in it: 16,711 tests passed and 127 were skipped.
- **The mutation proof.** [The inventory](2026-12-25-issue-861-review-on-the-stores-answer-mutants.json) holds 945 mutants in 15 files: 912 killed, each by one named test that passes unmutated, and 33 equivalent, each with a reason. Every mutant was run at `6c3b490df`. A result carries to the final code only where the mutant's lines and the lines beside them are unchanged, and the rest ran again. The version of `ReviewIndex` has no mutant; its reopen test fails with the old number.
- The proof led to code going: a stored field with no reader, a filter, and a condition that could decide nothing. It took one condition too many: a claim on a fix check names the report it checks, so without it a report whose fix was confirmed stayed open once its file moved. A review of that range caught it. A check that finds the report still stands does count, and tests hold each answer a check can give.
