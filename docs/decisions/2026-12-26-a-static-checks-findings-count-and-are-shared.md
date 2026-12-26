# STORAGE-21. A static check's findings count, and are shared, only from the review's own run

Each check has one slot of findings for each revision, and the newest write wins. A stamp says which run wrote it: `checkRuns[revision][check] = { request, task }`. Any write that changes a check's findings deletes the stamp. Only the check task's last commit writes one. `StaticProof` decides from it, for both the verdict and the export.

- **The verdict.** Another run may have replaced a check's findings. Inside the commit that records the verdict, such a static check or guardrail reads `failed` and its findings are dropped, whatever its record's status. A configured check that did not run leaves the review not reviewed. A repeat review runs a replaced check again. A run still going is attached to. A review handed check records with no run takes them as the caller's word. The CLI always has a run.
- **The export.** A static check's record is shared only when all of these hold. The stamp names the run's request and the task `CheckSources` recorded. The checks document holds that request, and it hashes to the key. It asks for a version of the check that stores no tool text, and it keyed everything the run read (else `unkeyed`). Otherwise the check exports as `failed`, `withheld` or `unkeyed`. A dismissal of a static finding with no such proof is refused with `unprovenRun`. Guardrails run no tool, so the test about tool text is for static checks only.
- **A skipped check.** Its record shares the findings it raised, under the same proof, so a reader counts them as the host does. With findings and no proof, it exports as `failed`, as above. A check record never names a lens, a decision question or the verifier. A record an older build stored has lost such a finding, and nothing in it says so, so a reader may still pass that round though its host blocked it.

Why: A slower, clean run overwrote a blocking one's findings, and the repeat review passed. A caller could also plant an older build's finding, holding a login, beside a genuine run.

Decided: maintainer, all (cs): 2026-11-17 (limits named), 2026-11-18 (own run only; no further proof in [PR #572](https://github.com/melian-agent/melian/pull/572)); that guardrails follow, and the dismissal rule, coordinator 2026-12-25; the export's proof coordinator, [issue #528](https://github.com/melian-agent/melian/issues/528); bare records and the skipped check builder; that an older build's record is taken at its word coordinator 2026-12-25, not a ruling

State: built, with three named limits, each needing a caller that forges a run or writes the store itself

Serves: [promise 8, 13](../promises.md).
