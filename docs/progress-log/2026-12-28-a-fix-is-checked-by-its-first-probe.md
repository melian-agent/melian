# The probe that found a problem is evidence of its fix

For [issue #922](https://github.com/melian-agent/melian/issues/922), by [the decision](../decisions/2026-12-28-a-fix-is-checked-by-the-probe-that-found-the-problem.md).

- A lens record keeps every probe that proved a finding, and `src/kept-probes.ts` runs them again in a later review.
- The verifier is shown what they do now. The coverage reader counts a proof as an earlier answer that the problem was there, and no longer treats a proved finding apart.
- `kept-probes.test.ts` takes a finding from its report to a green review, and holds each way it must stay open.

The first form made each script a gate: one that failed kept the finding from the verifier. The maintainer ruled that a verifier may approve a fix with or without the proof, and the gate went.

Before and after, for `load("../secret")`. The author's fix answers "refused" where the old script expects an error, so the script still fails. Before, only a person could close that finding. Now the verifier says why the failure is harmless, the lens reads the file again, and it closes. `melian coverage` says that its probe did not pass there.

A fresh reviewer tried to break each form before it was built. It found that a finding two attacks proved would close once the first was fixed, since only the first script was kept. Every script is kept now. It also found that a change could keep its own failing script from running, which now counts as not passing.

This also holds the four small edits [the review of record of pull request #972](https://github.com/melian-agent/melian/pull/972#issuecomment-8145091357) left:

- R1: the decision here amends the 2026-12-19 decision for a claim's `checks`.
- R2: two sentences of plan step 24 say that the first design's format is gone.
- R3: `sightingsOf` in core loses a parameter nothing passes, and a comment in the coverage reader gets its "or" back.

[The inventory](2026-12-28-issue-922-the-first-probe-is-evidence-mutants.json) holds 500 mutants that owe a claim. Each ran against one named test alone: 494 were killed, and six are equivalent, each with its reason. The first pass ran 478 at 65bb1614b. The second ran 328 again at 737379995, after its fixes, and the last two at a94e962d9. The gate then found that core did not count the records a claim's `proofs` name, so the 71 of that file ran again after the fix. One test failed at random, since it renamed a record a round names and left the round's list out of order. It failed 13 times in 25, and none in 25 once fixed. Every kill that rested on it was run again.

Pull request [#988](https://github.com/melian-agent/melian/pull/988) then reached `main` and was merged in here. Five files conflicted, two of them source. Since it changed files this proof covers, all 500 ran again at c3a57c443, with the same result: 494 killed, and the same six equivalent.

That pull request has every review write its records to the machine it ran on. So a test now holds what such a review does with a kept script. Without `--owed-from` it runs none, and it closes no earlier finding.

Four first reviews of pull request [#984](https://github.com/melian-agent/melian/pull/984) then ran on one head, 881ce8872. Each of these fixes has a test that failed first:

- 46d053d5a: a token straight after a newline or a tab passed the check that keeps tokens out of a stored script. The containment check of a round's probes shares the patterns, and missed it too.
- bd81b7c85: a verifier could not call a proved finding a false alarm at its own commit once an earlier verifier had failed.
- 0818eeb9e: `melian coverage` did not say what a probe did when its finding closed over unchanged code.
- b3028d09b: a repeat reused a probe's run after its environment changed, two reviews could overwrite each other's run, and earlier probes were shown outside the verifier's evidence budget. A probe that also passes where it was found no longer counts as passed.

The inventory now holds 562 mutants: 555 killed and seven equivalent. The fixes' own pass ran 477 at b3028d09b. It left 19 more than the known equivalents. A simpler helper, three tests and two test files the runner had left out answered those, and 181 ran again at c8fa14bf0. The other 381 keep their result, on lines no fix changed.

[The round on those fixes](https://github.com/melian-agent/melian/pull/984#issuecomment-8294148288) found that the GitHub pattern missed a token longer than 36 characters, or with a word straight after it. It takes both now, and its 16 mutants ran again and were killed. The round also asked for a test that the run limit counts each probe of a report, which is there now.

[The next round](https://github.com/melian-agent/melian/pull/984#issuecomment-8294838534) found that a proved report with no script to show took no part of the evidence budget, so about 270 of them passed it. Each counts now. The round also asked for tests of the parts of a kept run's key: the host, the revision and the probe's files. The inventory holds 571 mutants, 564 killed and the same seven equivalent. 46 of them ran again for this, 45 at e899a9029 and one at 83894575b.

[The third round](https://github.com/melian-agent/melian/pull/984#issuecomment-8295675901) found the same two kinds of defect again, so each got one rule in place of another patch, as the coordinator asked:

- No run of a kept script is stored, so the key above is gone, and its tests with it. Every review runs the scripts itself.
- `refutationNames` alone says what a refutation must name. One test runs each case through the tool, the verifier's words and the coverage reader.
- `shownEvidence` alone says what evidence fits. The prompt, the request's key and the unlocking of routes read it.

A fresh reviewer then read the batch. It found that a verifier was told of a deleted line after a force push, when nothing had been compared, and that one report with too many scripts kept the next from running. Both are fixed.

The inventory now holds 583 mutants at 0c1426fa4: 575 killed and eight equivalent. The rules' own pass ran 295 at bb099e64f, the next fixes' 321 at c0e0c4e02, and the last ten at 0c1426fa4.

[The round on that batch](https://github.com/melian-agent/melian/pull/984#issuecomment-8297797694) found two things no test held, and both are tested now: the 16 KiB bound is on all of a finding's probes together, and each finding of one run keeps its own.

[The next round](https://github.com/melian-agent/melian/pull/984#issuecomment-8298850413) passed, and named one behaviour no test held: a script kept with other files runs again with them. `kept-probe-files.test.ts` holds it now.
