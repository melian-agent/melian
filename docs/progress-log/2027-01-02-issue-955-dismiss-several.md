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

## Proof

[The inventory](2027-01-02-issue-955-dismiss-several-mutants.json) claims 410 mutants in the four files that guard trust or durability: `commands.ts`, `shared-dismissal.ts` and `main.ts` in the CLI, and `dismiss.ts` in the pipeline. Each ran against one named test, which passed first on the unchanged code. 407 were killed and 3 are equivalent. 403 of the 407 died at 2d715c59c. The other four, all in what the command says of planted text, died at 3e59e0fdb, once two tests asserted it. Merging `main` after that changed none of the four files.
