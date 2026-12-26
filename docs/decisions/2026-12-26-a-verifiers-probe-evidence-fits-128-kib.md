# LENS-27. A verifier's probe evidence fits 128 KiB

Evidence that fits `probeEvidenceBudget` reaches the verifier byte for byte. Past it, Melian cuts the parts a model or the head wrote. It cuts the largest first, to an equal size, and each keeps its first and last halves. It never cuts the attack's row in the plan, or Melian's own text.

If that still does not fit, the candidate gets no verifier and no credential is unlocked for it. It fails, and the review reads not reviewed.

With cut evidence the verifier may confirm what it was shown. It "must not refute or lower a claim because the part that would show it was cut". It answers plausible when the deciding lines were cut.

Why: Four merged probing claims could take about 1 MB, and fail on the model's context length after every probe had run.

Decided: maintainer 2026-11-16 (probing on first, on condition the bound comes next); the design coordinator

Serves: [promise 13](../promises.md).
