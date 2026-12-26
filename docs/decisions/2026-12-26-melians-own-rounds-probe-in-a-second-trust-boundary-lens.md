# LENS-28. Melian's own rounds probe in a second trust-boundary lens

Melian's `full` tier runs `trust-boundary`, which reads, and `trust-boundary-probes`, which extends it. The second's `deep` level sets `probe: { prober: medium }`, and `melian.yaml` pins it there with `level: { floor: deep }`. Where a probe may not run it reads instead, and the reason is recorded. In `melian round` it fails instead ([TRUST-14](2026-12-26-a-round-proves-probe-containment-before-any-login.md)). The lens and its trust-floor entry retire when [issue #497](https://github.com/melian-agent/melian/issues/497) closes.

Why: When it was added, a level that probed could not also read ([PR #494](https://github.com/melian-agent/melian/pull/494)).

Decided: maintainer, four rulings 2026-11-16 (cs), including "I've changed my mind, I'd like to turn on probes for our own lens run asap."

State: built. A level that probes now also reports what it reads ([TRUST-21](2026-12-26-a-probing-planner-reports-what-it-reads-under-its-own-source.md)). Folding the two lenses into one is not done ([issue #497](https://github.com/melian-agent/melian/issues/497))

Serves: [promise 18](../promises.md).
