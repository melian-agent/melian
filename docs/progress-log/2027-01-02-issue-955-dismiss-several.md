# Dismiss several findings with one command

Date: 2027-01-02. [Issue #955](https://github.com/melian-agent/melian/issues/955), by [the decision](../decisions/2027-01-02-one-command-dismisses-several-findings.md). It is the command alone. The rule on findings nobody answered stays in [issue #918](https://github.com/melian-agent/melian/issues/918).

## One case, before and after

Three findings, and one reason that answers them.

- **Before:** three commands, three readings of the store, three writes and three statuses.
- **After:** `melian dismiss "#12" <finding> <finding> <finding> --kind wont-fix --reason "read and accepted" --records git:origin`. One reading, three records in one write, and one status.

## What changed

- `recordDismissals` in `packages/pipeline/src/dismiss.ts` dismisses several findings in one commit and decides the verdict once. `recordDismissal` is now that with one finding.
- `SharedDismissals` in `packages/cli/src/shared-dismissal.ts` looks up every finding in one reading of a store, and writes all their records in one call.
- `--head` is taken with every kind.
- The round's comment prints one command for all the findings that wait for a person, where it printed a line for each.

## What went away

Nothing that one finding needed is kept apart: one path answers one finding and several. The round's comment no longer repeats its command for each finding.

## What the first reviews found

Codex, a GitHub round, a round on the branch's own build and the review of record all read f24d05044. None found a blocking defect.

- **No inventory, and one change no test caught.** The store's answers could be left out of what this machine records, and every test passed. A test now fails on it, and the inventory is below.
- **A mix of read and unread findings had no test.** One command that answers both now has one.
- **The sentences on planted text named no finding.** They now name the reports that are closed and those that are not.
- **A malformed ID after the first had no test.** It has one.
- **A store in a folder that stops half way can need a third run** before this machine decides its own verdict. The decision now says so, and where `--head` compares without a store.
- **`melian dismiss` read the pull request twice** ([issue #918](https://github.com/melian-agent/melian/issues/918)'s check found it). It now answers for the version it read first.

## What the next round found

The owed round at 07da4650d passed, with seven findings to acknowledge. One was the `AGENTS.md` sentence the maintainer had read. Three were one defect.

- **A finding left to another store failed the whole batch**, when a caller of `recordDismissals` gave no store's answer for it. The dismissals had landed. The CLI always gives one.
- **The command printed for planted text wrote a line break in a reason as `\u000a`.** It now prints the reason on one line.
- **`--head` without a store had a test for `removed` alone.** Another kind has one now.
- **A round's comment that says why the round counts for nothing could pass GitHub's limit**, and so not post. It now leaves out what the shared records decided, and keeps the reason.

## What the third round found

The round at ce1093e7b passed, with five findings to acknowledge. Two were the sentence of `AGENTS.md` and the reason of several lines, both answered above.

- **With no store named, a finding this machine's round took from the shared records was called dismissed**, and no later review here would read that. It did so for one finding before this change too. It is refused again, and the message names `--records`.
- **Two options said that a store answers a finding, and each round found them at odds.** One is gone: the store's answer alone now says it, and the command gives one only where a later review reads it.
- **No test had a verdict that shows one finding dismissed and the other still live.** One does now, in both orders.
- **The command a round's comment prints named no commit**, so it could answer for a version nobody had read. It now carries `--head`.

## What the fourth round found

The round at 6956f71c7 passed, with seven findings to acknowledge. Two were answered before, and two were one defect.

- **Planted text was dismissed on this machine with an ordinary finding it had merged into**, though nobody had answered it. The fix before this round caused it, by asking the store for less. Every dismissal now leaves such text live, whether or not a store answers. The store's own rule already did.
- **A very long list of what waits pushed the verdict out of a round's comment.** The list now gets half the comment at most. Past that, the comment names the command that lists it.
- **Two refusals had tests with one finding alone.** Each now has one with two: both refuted, and one this machine's round made beside one it took from the store.

## What the fifth round found

The round at 6f1a118c6 passed, with four findings to acknowledge. Two were answered before.

- **An old verdict could still be published** after one command answered a finding in the words it already had, and another that only a store holds. This machine now counts the second as a change too, so the review must run again first.
- **No test read this machine's own state after a store refused two answers.** One does now. The code was right.

## Proof

[The inventory](2027-01-02-issue-955-dismiss-several-mutants.json) claims 410 mutants in the four files that guard trust or durability: `commands.ts`, `shared-dismissal.ts` and `main.ts` in the CLI, and `dismiss.ts` in the pipeline. Each ran against one named test, which passed first on the unchanged code. 408 were killed and 2 are equivalent. Most ran at 2d715c59c, and each line changed since ran again after its change. Merging `main` changed none of the four files.
