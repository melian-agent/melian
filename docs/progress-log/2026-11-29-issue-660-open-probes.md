# [Issue 660](https://github.com/melian-agent/melian/issues/660): the reminder names each failed probe a prober left open

[Issue #660](https://github.com/melian-agent/melian/issues/660). The maintainer ruled on 2026-11-28, in the coordinator's session, for option A, and let the builder land B first if A proved more than a small change. A needs a new kind of verifier claim, its wording, an answer that writes a finding's place and severity, and version bumps, so this pull request lands B. [Issue #669](https://github.com/melian-agent/melian/issues/669) holds A. [The decision](../decisions/2026-11-29-the-reminder-names-each-open-probe.md) records B.

The prober's one reminder now gives a line for each failed probe it left open, and names the last probe of that attack that passed. The lens record names the same probes, so the message no longer says no probe passed when one did.

## Reproduction

Three new tests in `packages/pipeline/test/probing-level.test.ts` failed at 51e49898c, on `main`, and pass on the branch:

- "names a failed probe the prober left open, and the probe of its attack that passed, in its reminder and its record" failed with `expected 'Attack 1 has no finding on a probe th…' to be 'Probe p42 of attack 1 failed…'`.
- "names each failed probe left open, and each attack no probe answered, in one reminder and the record" failed the same way, and on the record with `expected 'its prober left attack 1 with no find…'`.
- "names the last probe of the attack that passed, not a later one of another attack, nor one that failed or showed nothing" failed the same way.

## How the reminder is tested to reach the prober

The tests run the real lens on the fake model. Each conversation is scripted by request, so a fake answers only the request it is given. Each test asserts the whole reminder the prober received, with `toBe` on that request's last user message, and the whole record's reason. The bounds:

- One open probe whose attack has a later passing probe: the reminder names the open probe and the passing one.
- Several open probes and attacks no probe answered: one reminder, one line for each open probe, then one line for the unprobed attacks.
- An attack with probes that passed, failed, passed, failed and were killed, and a passing probe of another attack after them: the reminder names the last passing probe of the same attack, not the other attack's, nor one that failed or showed nothing.

`packages/pipeline/test/probing.test.ts` asserts `answerPrompt`'s exact text for one unprobed attack and several, one open probe, and open probes with and without a passing probe beside an unprobed attack.

## Files that guard trust

This changes when a review counts as complete, so these are the files that guard trust, and their mutants are proved by hand:

- `packages/pipeline/src/review.ts`: `unanswered`, which decides which probes and attacks are open, the reminder's condition, and `unansweredNote` and `lensRecord`, which write the record.
- `packages/pipeline/src/probing.ts`: `answerPrompt` and its wording.

## Mutants

`npx melian mutants list 51e49898c...69153288a --json --all` lists 134 mutants: 116 generated and 18 ignored by configuration. Each of the 112 killed was run against one named test that passed unmutated and failed with the mutant, exactly one test collected each time. The other four are equivalent, each with its reason, two on the empty plan's outcome and two on the record's read of `probing.left`. The rows are in `2026-11-29-issue-660-open-probes-mutants.json`, and the runs in `-mutant-runs.json` beside this entry.
