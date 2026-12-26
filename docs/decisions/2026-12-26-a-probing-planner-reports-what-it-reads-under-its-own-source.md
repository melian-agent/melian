# TRUST-21. A probing planner reports what it reads, under its own source

A level that probes has two model conversations. The planner reads the change and plans attacks. The prober runs them. The planner also reports the defects it finds by reading, and the verifier judges those as reading claims. Only a prober's passing probe refutes. When a quick run moves up to a level that probes, only the prober may restate or refute what the quick run found. The planner's report never lowers it.

The two report under separate sources: `<version>@<level>@planner` for the planner, and the run's own source for the prober. Both reports stand, and merge as two lenses' reports do. The merged finding takes the stricter severity and the stronger cause. So it can block when neither report alone would. At equal severity the prober's wording is shown. A probe is attached only to the prober's claim.

The planner records its plan early, with `record_plan`. What happens without a plan depends on why:

- The budget ended first: the lens reads `ran`, stopped short. Under `--require-probes` it reads `failed`, with cause `no-plan`.
- The planner finished with budget left: it is reminded once, then the lens fails.

A shared record's `sourceVersion` accepts only `<version>`, `<version>@<level>` and `<version>@<level>@planner`. A probing run's lens record holds both its sources.

Why: Defects no probe can reach, such as a workflow that leaks a login, were lost. One shared source dropped a report.

Decided: maintainer 2026-12-04 and 2026-12-05 (cs), issues [#497](https://github.com/melian-agent/melian/issues/497) and [#713](https://github.com/melian-agent/melian/issues/713), "yes, both stand merged"; how the verifier is chosen and shared-record details coordinator

State: built

Serves: [promise 13, 18](../promises.md).
