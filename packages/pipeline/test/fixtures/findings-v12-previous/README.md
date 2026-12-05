# A version 12 findings document

`findings.json` holds a findings document that version 12's code wrote, at commit `61848c503`, the base of [issue #688](https://github.com/melian-agent/melian/issues/688)'s branch.
A throwaway test in that checkout, with no change applied, called `upsertFinding` and then `upsertVerification` on a memory store and wrote the snapshot.
The verification is a confirmed report that states no choice of severity, at that code's verifier version, `99ad713f6541bc24`.
`findings-v12-reopen.test.ts` writes the snapshot through a version 12 document token, then reopens SQLite with the current definition.
