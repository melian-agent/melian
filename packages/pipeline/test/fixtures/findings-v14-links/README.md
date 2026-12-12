# A version 14 findings document with inheritance links

`findings.json` holds a findings document that version 14's code wrote, at commit `313236461`, the base of the pull request that added version 15 for [issue #732](https://github.com/melian-agent/melian/issues/732).
A throwaway test in that checkout, with `packages/pipeline/src/findings.ts` as `main` had it, opened SQLite and called `upsertFinding` with three lens findings at `rev1`.
It dismissed the first, `130980e114783a07`, with a severity, and called `replaceInheritances` to link the second, `17fbc475fd2c36c8`, as inherited and the third, `18165d0e50dba13d`, as proposed. Then it wrote the snapshot.
Each link holds the dismissal identity version 14 computed, `61f7bdc67d82d0b1`.
`findings-v14-reopen.test.ts` writes the snapshot through a version 14 document token, then reopens SQLite with the current definition.
