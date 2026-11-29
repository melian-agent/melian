# [Issue 437](https://github.com/melian-agent/melian/issues/437) part 2: round on 0f77e8783, four acknowledges fixed

[Issue #437](https://github.com/melian-agent/melian/issues/437), [pull request #667](https://github.com/melian-agent/melian/pull/667). The Melian round on 0f77e8783 raised four P2 acknowledges.

A checks task another build ended aborted stayed named under its key, so the build that created it attached to the aborted run on every later review and threw "the fast checks ended aborted". `runChecks` now treats an aborted task under the key as replaceable, through `attachable` as the other producers do, in 16384dc35. The test "runs again under its own key once another build ended the key's task aborted", in `packages/pipeline/test/checks.test.ts`, failed at 0f77e8783 with `CheckError: the fast checks ended aborted: aborted` at its second `runChecks`, and passes with the fix. Its 11 generated mutants are all killed, each by one named test that passed unmutated: `2026-11-29-issue-437-2-aborted-checks-mutants.json` and `-mutant-runs.json` beside this entry.

Three paragraphs of `docs/guidelines/pipeline.md` still described attach and resume as before the build check: triage's key and abort, the walkthrough's attach, and `resumedProviders`. Each now names the build check and the unidentified install.
