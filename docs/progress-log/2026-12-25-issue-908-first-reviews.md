# Issue 908's first reviews, and their fixes

For [issue #908](https://github.com/melian-agent/melian/issues/908). [Pull request #910](https://github.com/melian-agent/melian/pull/910)'s first head, b55a60825, had three reviews: the workflow round, a round from its own build, and the review of record. None blocked. Codex's adversarial review did not run. The maintainer ruled on 2026-12-25, in the coordinator's session, "Codex waived for all", until its usage limit lifts.

- 960780967, finding c616570080681f24: a skip no proof covers, such as guardrails handed in with no run or a host's own check, shared whatever the store held under its name. It is now withheld when it holds a finding.
- 960780967, finding e67297c8ee67ddaa: a check record that named a lens and said it was skipped could carry that lens's findings, past the proof a lens record owes. The payload check now accepts a finding under a skip from the guardrails or a static check alone.
- 22bfd5e3b: a test that a host's own check that ran still shares its finding, which a surviving mutant showed was untested.
- R1 of the review of record: a record an earlier build stored still hides the lost finding. The decision now names the limit.
- The review of record also found a line in `docs/guidelines/pipeline.md` that said a skipped check reports nothing. It is corrected.

The tests for the two round findings failed at b55a60825 for the reported reasons: the payload check accepted each forged skip, and the shared record held the planted text.

[2026-12-25-issue-908-first-round-mutants.json](2026-12-25-issue-908-first-round-mutants.json) covers b55a60825...960780967 with claims in `record-payloads.ts` and `review.ts`: 37 mutants, all killed, each run alone against its named test.
