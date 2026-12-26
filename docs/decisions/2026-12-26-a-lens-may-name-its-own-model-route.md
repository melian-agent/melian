# CONFIG-14. A lens may name its own model route

`lenses.<name>.route` takes the same keys as `models.<tier>`, and needs `model` or `accept`. Only the root sets `accept`, `unavailable` and `acceptOverridden`. A preference may set `model`, `thinking` and `fallbacks`. A nested file that sets any route key is a configuration error.

A lens with a route runs every level on it and ignores `tier`. A committed lens route inherits `acceptOverridden: false` and `unavailable: fail` from its levels' tiers unless it states its own, so "a route never quietly lifts a guard a maintainer put on the tier." A preference route on a lens with no committed route is judged by each level's committed tier. `--model` replaces every lens route unless a guard refuses it.

Why: Moving the design lens to Codex had meant re-tiering seven lenses through extension files.

Decided: maintainer 2026-11-08, a builder's session, [issue #243](https://github.com/melian-agent/melian/issues/243)

Serves: [promise 10](../promises.md).
