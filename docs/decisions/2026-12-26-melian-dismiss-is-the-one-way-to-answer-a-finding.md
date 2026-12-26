# FINDING-9. `melian dismiss` is the one way to answer a finding

`melian dismiss <range|#pr> <id> --kind <false-positive|wont-fix|mitigated-elsewhere> --reason <text> [--mitigated-by <path>]... [--only]`

The reason is required, trimmed, and at most 1,000 characters. `--mitigated-by` goes only with `mitigated-elsewhere`, and names a path in the head. For a report of planted text, the kind decides whether earlier reviews count again ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)). The dismisser is the git author. [FINDING-6](2026-12-26-findings-merge-structurally-never-by-verdict-never-by-chaining.md) says which reports of a merged finding a dismissal takes. The command names each report it dismissed, and each it left live. `--only` takes the one report its ID names.

**Only the newest revision.** A revision is one base and head of a change. The command takes only the newest one the changeset holds. Every review makes its revision the newest as it starts, before its lenses run, even when it attaches to earlier work. A review checks that it is still the newest at two points: when it commits which dismissals reopen, and when it would record its verdict. If it is not, it ends not reviewed and changes nothing.

**An older stored review.** A build that named no run may have stored the review, and the review may hold a static check or guardrails. The dismissal is then recorded, the verdict stays as it was, and the command exits 1 and asks for a fresh review.

Why: Only adjudication writes resolution.

Decided: command not recorded; newest revision and stale review maintainer 2026-12-20 (cs), "807 dismiss newest only", "807 stale review not reviewed"; the check at the verdict, and the fresh-review request, coordinator

Serves: [promise 4, 5](../promises.md).
