# A version 14 findings document

`findings.json` holds a findings document that version 14's code wrote, at commit `313236461`, the base of the pull request that added version 15 for [issue #732](https://github.com/melian-agent/melian/issues/732).
A throwaway test in that checkout, with `packages/pipeline/src/findings.ts` as `main` had it, called `upsertFinding` on SQLite with one lens finding, then `dismissFinding` at that revision with a severity, and wrote the snapshot.
`findings-v14-reopen.test.ts` writes the snapshot through a version 14 document token, then reopens SQLite with the current definition.
