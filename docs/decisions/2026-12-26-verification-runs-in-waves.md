# LENS-23. Verification runs in waves, and a replaced one retires its judgements

**Waves.** A wave is one verification task over the candidates of the lenses that have ended so far. A defect is verified once every lens that reported it has ended. If a later lens reports it too, it is a new candidate, verified again with every report, and the last verification decides. The final step copies each wave's outcome that still holds and verifies the rest. A defect an earlier round also reported waits for the final step ([STORAGE-30](2026-12-26-an-earlier-rounds-report-is-judged-once-with-this-rounds-own.md)). Waves run one at a time. A wave owns its writes only until a later one verifies any of its claims. The report's commit checks that.

**Replacement.** Creating a replacement verification clears the revision's judgements and points the index at the new task, in one commit. The new task judges every claim again, except an outcome the final step may copy.

**Refusal.** Policy may refuse the verifier, or its route may have no credential. The commit that creates the adjudication task carrying the refusal also clears the judgements and detaches the verifier.

A live verification resumes.

Why: Verification waited 144 to 312 s for the design lens. An old confirmation kept blocking, or an old refutation hid a finding, after the verifier was refused.

Decided: waves maintainer 2026-11-07, option A on [issue #253](https://github.com/melian-agent/melian/issues/253); replacement and refusal builder

Serves: [promise 9, 13](../promises.md) (replacement and refusal); none (waves, which only save time).
