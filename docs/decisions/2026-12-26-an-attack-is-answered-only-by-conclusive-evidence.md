# TRUST-17. An attack is answered only by conclusive evidence

An attack is one way a planner thinks the change could be broken. A probe tests it. A probe shows something only when it exited within its time and output limits with a code other than 125. A probe that timed out, was cut, was ended by a signal, left no record or exited 125 shows nothing. Exit 124 is an ordinary failure.

Exit 0 counts only when the probe's own process also reported 0 as it exited, since Node reads some kills as exit 0. Otherwise the probe shows nothing.

The `tests` lens may probe. An attack is answered in one of these ways:

- **When a probe of it failed:** by a finding that rests on one of its failed probes, even if the finding is later refuted. Or by `skip_attack`, which closes each failed probe by its ID with a stored reason. It refuses a probe that was not run here, that belongs to another attack, or that did not fail.
- **Otherwise:** by a skip with a reason, or a probe that shows something.

One reminder names each open failed probe. A lens that still leaves one open is recorded as `ended`, naming it, and the review reads not reviewed. The exception is a prober whose budget ended first.

Why: A probe ended by SIGKILL left its lens reading `ran`. A probe that killed itself with signal 34 read as a pass.

Decided: maintainer 2026-11-16 ([issue #493](https://github.com/melian-agent/melian/issues/493), option C), 2026-11-17 ([PR #532](https://github.com/melian-agent/melian/pull/532), relayed; exit 0 option A), 2026-11-18 ([PR #532](https://github.com/melian-agent/melian/pull/532)), 2026-11-28 ("Agree", [issue #660](https://github.com/melian-agent/melian/issues/660)); the 1 s wait, exit 124 and field shapes builder

Serves: [promise 13, 18](../promises.md).
