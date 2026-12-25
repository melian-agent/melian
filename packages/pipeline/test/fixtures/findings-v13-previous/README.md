# A version 13 findings document

`findings.json` holds a findings document that version 13's code wrote, at commit `db6921ab0`, the base of [pull request #733](https://github.com/melian-agent/melian/pull/733).
A throwaway test in that checkout, with no change applied, called `upsertFinding` on a memory store with one lens finding under a probing run's source, `1a2b3c4d5e6f@deep`, and wrote the snapshot.
`findings-v13-reopen.test.ts` writes the snapshot through a version 13 document token, then reopens SQLite with the current definition.
