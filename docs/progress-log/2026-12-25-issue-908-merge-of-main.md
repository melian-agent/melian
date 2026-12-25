# Issue 908 meets the fix check's lens records

For [issue #908](https://github.com/melian-agent/melian/issues/908). 9bc21ec04 merges `main` at 41b8f68d1 into [pull request #910](https://github.com/melian-agent/melian/pull/910). [Pull request #902](https://github.com/melian-agent/melian/pull/902) had changed the same lines of `sightingsOf` in `packages/core/src/record-payloads.ts`.

- `main` made a refusal name the list the finding is in, `/checked` or `/sightings`. This branch lets a skipped check's finding name any version Melian writes, since the check's result names none. The merged function does both.
- A new test in `lens-payload-v5.test.ts` covers where they meet. A lens record's "fixed" answer must name its own run's version, though a skipped check's finding need not. A check record named for the lens is refused.
- `code-hashes.ts` clashed too, and was generated again.

[2026-12-25-issue-908-merge-mutants.json](2026-12-25-issue-908-merge-mutants.json) covers 41b8f68d1...9bc21ec04 with claims in `record-payloads.ts`: 37 mutants, all killed, each run alone against its named test at 9bc21ec04.
