# LENS-29. Probing wording comes from code; a lens file may add prober text

Core writes what a planner, a prober and the verifier are told about probing, in `lensProbingWording`, for `trust-boundary`, `tests` and `correctness`. Another lens may probe only by extending one of those, and then uses its words. `Lens.load` refuses any other lens that sets `probe`. It also refuses one that takes a built-in's name without extending it.

A lens file may add a `prober` key of at most 8 KiB of UTF-8. It goes to the prober alone, after Melian's wording and before the lens's policy. It comes from every file in the `extends` chain, the built-in's first, read from the same revision as the lens's body.

Why: The wording for `trust-boundary` contradicts a `tests` lens. Wording in `LENS.md` alone would let a head write the rule its claims are judged by.

Decided: maintainer 2026-11-16 ([issue #483](https://github.com/melian-agent/melian/issues/483), the `extends` approach) and 2026-12-06 (cs) (`prober` text); table, refusals and key coordinator; wording builder

Serves: [promise 15, 18](../promises.md).
