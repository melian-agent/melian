A verifier's answer from the shared records now stands when only the verifier's instructions change, for [issue #963](https://github.com/melian-agent/melian/issues/963). [The decision](../decisions/2026-12-27-a-verifiers-answer-outlives-its-instructions.md) says why. It was built before the maintainer had answered, and pushed once he had ruled "Answers stand".

`countedVersions`, beside the instructions, lists the versions whose answers count. `Judgements` in `coverage-reader.ts` looks a claim's version up there, where it compared it with the version in use. Under a `strict` version it left out a refutation and took the lowering off any other answer. [The first reviews](2026-12-27-issue-963-first-reviews.md) changed the second.

The new tests ran first against the old comparison. Eight failed, each because the old answer closed nothing or was asked for again: five that an earlier version's answer counts, one with two versions' refutations side by side, and two whole reviews that asked the verifier once more. All pass with the change.

The mutation inventory is [beside this entry](2026-12-27-issue-963-answers-outlive-instructions-mutants.json): 22 mutants in the two source files, each killed by its named test at `f98723d79`, and each of the seven tests named passes on the unmutated code. Reading the list before the run showed one that would live, since only a refutation was tested under a version nobody listed. The test now covers all three answers.

## The attack

The rule was attacked on a prototype before it was built, [as the issue records](https://github.com/melian-agent/melian/issues/963#issuecomment-8111046670). Those tests were then fitted to the list and run on this change, on top of [pull request #944](https://github.com/melian-agent/melian/pull/944), whose status reads every answer on record. All 77 pass. They are not committed: they hold a copy of the old reader to compare with. Over 3,000 random histories of reports, answers and pushes:

- the change decides what the old rule would have, had the instructions never changed, in either order of the records;
- marking a version `strict` never makes the finding milder. In 135 histories it made it stricter.

The second first failed, on history 196, because I had stated it of each report. A `strict` version can leave a newer report unanswered. The newer report then takes over the older one's debt, as any report not yet answered does. The finding still waits, at the newer report's severity, which is no lower.
