# LENS-26. A lens level may probe, as a planner and a prober

`probe` on a level names the prober's tier, or else the level's own, and each probe's time limit. That is 30 s, and at most 10 minutes.

**The planner** reads the lens's instructions, the change, the base's decisions and the findings of the last earlier revision. It reads no pull request comments. It writes one plan with `record_plan`. It also reports the defects it finds by reading, which the verifier judges as reading claims ([TRUST-21](2026-12-26-a-probing-planner-reports-what-it-reads-under-its-own-source.md)).

**The prober** gets the plan, without the diff or the lens's body. It answers each attack with `run_probe` or `skip_attack`. Its finding rests on a probe that failed: a non-zero exit, not a timeout, a signal or cut output. The review runs that probe again before the verifier starts. `report_verdict` refuses `confirmed` unless it failed again.

**When a level probes.** All of these must hold: the head is one the reviewer vouched for or a trusted writer's; an empty probe runs; the head's tree opens within its limits, with no link out; and the prober's tier has a model. Otherwise the level reads as one without `probe`, and the record says why.

**Budgets.** Each conversation takes the level's token and tool budgets whole. They share the findings budget. When the prober runs on its own tier, its check's lineage does not name that model (accepted, [issue #438](https://github.com/melian-agent/melian/issues/438)).

Why: On trust surfaces, reviews of record found by probing what rounds missed ([PR #275](https://github.com/melian-agent/melian/pull/275)).

Decided: maintainer 2026-11-07 ([issue #288](https://github.com/melian-agent/melian/issues/288); writers' comments only, at most 20 and 8 KiB, if a measurement shows a miss), 2026-11-08, 2026-11-09, 2026-11-13; lineage gap read 2026-11-15 (cs); that the planner reports maintainer 2026-12-04 (cs) ([TRUST-21](2026-12-26-a-probing-planner-reports-what-it-reads-under-its-own-source.md))

Serves: [promise 17, 18](../promises.md).
