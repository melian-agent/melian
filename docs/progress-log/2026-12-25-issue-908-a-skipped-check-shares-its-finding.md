# A skipped check shares the finding it raised

For [issue #908](https://github.com/melian-agent/melian/issues/908), found while fixing [issue #562](https://github.com/melian-agent/melian/issues/562) and written at [the decision](../decisions/2026-12-25-a-skipped-check-shares-its-finding.md).

- `exportRound` in `packages/pipeline/src/review.ts` gathers a skipped check's findings, of any tool version, and withholds them without the proof a check that ran needs. `reviewPayloads` in `packages/core/src/record-payloads.ts` accepts them.
- The issue's test failed on `main` at d39a3d039 with `blocking: false` where the host's verdict says `true`, both for a finding that names a tool version and for one that names none. It passes now.
- Two tests [pull request #904](https://github.com/melian-agent/melian/pull/904) added shared a skip as skipped although their fixture had planted a finding under it. Each now runs with the finding, which is withheld, and without it, as before.

[2026-12-25-issue-908-mutants.json](2026-12-25-issue-908-mutants.json) holds 60 generated mutants of `record-payloads.ts`, `findings.ts` and `review.ts`. Each was run by hand. A named test alone kills 59, after passing unmutated, and one is equivalent. Three survived at first, on a failed check whose slot holds a finding, and got a test.
