# A round between fix passes reviews the fix alone

Status: ruled by the maintainer on 2026-12-20, in the coordinator's session. The coordinator set out three options, a trial first, adoption at once, or waiting for the owed-only round, and recommended the trial; the maintainer answered "delta interim now".

Amends: [The three reviews run first on one head](2026-11-27-three-reviews-on-one-first-head.md), what a round after a fix pass reviews: the fix's own range, where it said each fix pass gets a Melian round

## Problem

After the first reviewed head, every fix pass got a full Melian round, and two where the pull request changes Melian's review code: one from the `melian round` workflow and one from the builder's own build. A full round reads the whole pull request again, though a fix pass changes tens of lines of it.

Example: on 2026-12-20 the rounds on [pull request #858](https://github.com/melian-agent/melian/pull/858) cost $25.66, $26.80 and $16.96 and took 14 to 34 minutes each, and [pull request #802](https://github.com/melian-agent/melian/pull/802) paid $22.62 and $19.35 for two rounds on heads one small fix pass apart. An expired login had raised those prices about threefold, but the shape holds at the usual price: most of what each round read had not changed since the round before.

The owed-only round, [issue #805](https://github.com/melian-agent/melian/issues/805), is the real answer: each lens reads again only what it still owes, and earlier findings carry. Its code is weeks away.

## Choice

Until the owed-only round can review a fix pass, a round between fix passes is a range review of the fix: `melian review <last reviewed head>...HEAD`, run by the builder in its own session with its own build. The final head gets a full round from the `melian round` workflow, and a full own-build round where the pull request changes `packages/` or `.melian/`. A fix for a finding of that full round is followed by another full round.

A merge of `main` is not a fix. The range starts at the merge commit, so the round does not review other pull requests' code.

## Why

- Melian already reviews any range, so this needs no code.
- The full round on the final head stays the round of record. It sets `melian/review`, and [the convergence decision](2026-10-15-review-loop-convergence-rules.md) already makes the last round before the queue a full one.
- A fix starts from a failing test, so the fix-range round is a second check on the fix and not the only one.

## What this gives up

- A fix-range round is briefed on the fix's lines. A fix that breaks the pull request's unchanged code is found only if a lens goes looking, or by the final full round.
- It knows no earlier finding. It cannot say a finding was fixed, and it carries none forward.
- It sets no status, and a detached worktree stores each range as a changeset of its own.
- Rounds sample what they read. Several full rounds each read a different part of unchanged code, and [pull request #116](https://github.com/melian-agent/melian/pull/116) found late defects that way. One full round at the end is a thinner net.
- The rule was adopted unmeasured. No one had compared a fix-range round with a full round on one head, for findings, cost or time. The coordinator measures it on the first pull requests that use it and reports to the maintainer.

## What does not change

The three reviews on the first reviewed head. The conditions for marking a pull request ready and queueing it: CI green and `melian/review` at `success` on the exact head, from a full round. Who runs each round.
