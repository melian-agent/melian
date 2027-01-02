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
