# TRUST-16. Probing holds fixed limits that no level lifts

A prober is the model conversation that runs probes. It runs at most 48, two for each of the 24 attacks a plan may hold. Before the verifier judges a claim, Melian reruns the probe the claim rests on. It reruns a probe once, however many claims cite it, so at most 48 more. Melian refuses probes for a head of more than 100,000 files or 1 GiB, or whose listing from git passes 64 MiB. In an Actions round that fails the probing level, so such a pull request needs a host round.

A rerun that passed or failed stands. One that timed out, was cut, was ended by a signal, exited 125, left no record of its ending or was refused runs again.

A probing run's key names its whole environment. A probe refuses to open on a host other than its run's. [LENS-30](2026-12-26-a-finished-lens-run-is-reused-when-its-request-is-unchanged.md) says when a finished probing run is reused.

Why: Codex's ninth review of [PR #296](https://github.com/melian-agent/melian/pull/296) found unbounded probes.

Decided: maintainer, [PR #296](https://github.com/melian-agent/melian/pull/296), a builder's session, 2026-11-09 (limits) and 2026-11-10 to 2026-11-13 (reruns)

Serves: [promise 7, 17](../promises.md).
