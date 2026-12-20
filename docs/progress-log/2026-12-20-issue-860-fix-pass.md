# [Issue #860](https://github.com/melian-agent/melian/issues/860): the first fix pass

[Issue #860](https://github.com/melian-agent/melian/issues/860), on [pull request #871](https://github.com/melian-agent/melian/pull/871). The pass answers the three reviews of the first reviewed head, 798a516: Codex's adversarial review, the Melian round from this branch's own build, and the Claude review of record.

Each fix began with a test that failed on 798a516 for the reported reason.

- **The relay's freshness rule** refused a batch that reused a record its basis already held. A record of the batch's that the basis held is on the tip by right. `sameRecords` in `packages/cli/src/relay.ts` now takes every record on the tip that is the basis's or the batch's own, and every record of the basis must still be on the tip. The relay's check and the guard on `GitRecordStore.add` call that one function, and its tests take the decision's cases.
- **The relay read a basis only beside a covered skip.** A round whose account names a basis now has it read whatever it skips. A `dir:` basis is refused as `directoryBasis`, since no reader after the review that wrote it can read that store. A `git:` basis must name the approved base as its policy and a state the store answers for.
- **`RecordedRound` no longer accepts a covered skip.** It reads every round whose account names a basis as not reviewed, until [issue #877](https://github.com/melian-agent/melian/issues/877) gives it a reader of records at a `git:` basis. This gives up one thing: `melian findings --records` cannot read an owed-only round as passed. The directory callback in `packages/cli/src/commands.ts` went with it.
- **A commit lookup that ran past its deadline read as off the branch.** `RecordRepository.hasCommit` now fails as `unreachable` when git timed out.
- **A claim's `from` named every lens text that shared the finding's ID,** an escalated quick run's and another lens's included. It now names only texts under the claim's own source.
- **A claim's `probed` named every probing record among them,** whether or not the claim's candidate carried a probe. It now names them only when the verification task's input carried that claim's probe.
- **A lens export that git failed ended the review** with a `TypeError` from the verification writer. It now writes no verification record, as its comment intended.

Version 6 claims are still applied as version 5's are. The readers that use `from` and `probed` are [issue #873](https://github.com/melian-agent/melian/issues/873)'s, and Codex's review advises against shipping version 6 before them.

The pass also corrects seven rows of [the first inventory](2026-12-20-issue-860-mutants.json). Six named a test renamed before 798a516, and the equivalence at `relay.ts:121` was wrong. Each now names an existing test that fails under it at the pass's head, run alone after it passed unmutated.

[The fix pass's inventory](2026-12-20-issue-860-fix-pass-mutants.json) lists the mutants of `798a516...a6c94d7` with the same `--claims-in` files the pull request names. Its 73 generated mutants owe claims: 61 fall to a test this pass added, 10 to an older test, and 2 are equivalent, each with its reason. A scratch runner applied each at a6c94d7 by its columns and ran its named test alone, after that test passed unmutated; every claimed kill failed.

Two kills needed the whole package suite to find their test. The mutant that ends the early lens exporter's `?? []` falls to `review-records-export.test.ts`. Dropping the `?.` on `verify` falls to a delivery test in `verification.test.ts`.
