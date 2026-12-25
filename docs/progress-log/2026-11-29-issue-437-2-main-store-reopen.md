# [Issue 437](https://github.com/melian-agent/melian/issues/437) part 2: main's store re-recorded at lens version 8

[Issue #437](https://github.com/melian-agent/melian/issues/437), [pull request #667](https://github.com/melian-agent/melian/pull/667). The review of record's R2 asked whether the reopen test's store meets the rule that every version bump ships a reopen test from a store the old version's own code wrote.

It did not. The store was written at 9ffc8330d with `melian.lenses` at version 7, and main has since moved the lens task to version 8. The capture was rerun with main's own code at 68ab22464. The store holds a completed task of each kind (checks, check, decision, lenses at version 8, verification, summarize) and a pending copy of each.

`build-refusal-reopen.test.ts` now asserts three things:

- "reads each task at the version main's own code stored it" reads every completed and pending task from the store and checks its version against main's, so the claim cannot drift from the fixture.
- The existing test still shows each pending task ends aborted with no model call and no provider unlocked.
- "asks the lens again on a repeat review of the head main reviewed, reusing nothing from main's completed lens task" reviews the same head with the current code. The completed version-8 lens task reopens without throwing and stays completed. The repeat review reuses nothing from it and asks the lens again, because the lens request key holds `code`, which main's run never recorded.

Mutation: deleting `code: codeVersion("lens"),` at `packages/pipeline/src/lens-request.ts:130` failed the repeat-review test with "expected [] to have a length of 2 but got +0".

`capture.test.ts.txt` now takes the main commit from `CAPTURE_COMMIT`, so a later recapture names its own commit.
