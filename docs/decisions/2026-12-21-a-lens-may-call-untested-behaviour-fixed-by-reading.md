# A lens may call untested behaviour fixed by reading

Amends: [a guard counts as tested only when a failing mutation proves it](2026-10-07-tested-means-a-failing-mutation.md), for review findings only: whether Melian's fix check may end an `untested-behaviour` finding without running the mutation

Choice: when Melian's fix check hands a lens an `untested-behaviour` finding, a level that does not probe may answer "fixed". The fixed report names the mutant and the test that now kills it, and the verifier judges it by reading the test against the mutant, with nothing run. A confirmed answer ends the finding's debt, as [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md#a-finding-of-untested-behaviour) sets out. The amended decision still binds everything else: a builder's proof, a fix pass's inventory and the hand proof for code that guards trust or durability still need a mutation run and a test that fails.

Why: the maintainer ruled on 2026-12-21, in the coordinator's session, "855 untested by reading": a lens that only reads may call an untested-behaviour finding fixed. The coordinator recorded the ruling on [pull request #868](https://github.com/melian-agent/melian/pull/868#issuecomment-7898128244). Without this amendment the fix-check design would contradict the 2026-10-07 decision, which counts a guard as tested only when a failing mutation proves it.

What it gives up: reading a test against a mutant is how a builder's inventory claimed kills that a run showed false, on [pull request #131](https://github.com/melian-agent/melian/pull/131) and [pull request #135](https://github.com/melian-agent/melian/pull/135). A check confirmed by reading can end the debt for a mutant that still survives.
