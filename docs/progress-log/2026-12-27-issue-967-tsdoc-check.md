# The gate checks where TSDoc is allowed

For [issue #967](https://github.com/melian-agent/melian/issues/967), as [the decision](../decisions/2026-12-27-the-gate-checks-where-tsdoc-is-allowed.md) sets out.

- `scripts/check-tsdoc.mjs` finds TSDoc on code no package exports, by asking the compiler. Its test runs in the gate's Vitest run and takes about three seconds on this repository.
- It found 479 breaches. 22 were in test files that no open pull request touches, and are plain comments now. The other 457 are listed in `.tsdoc-internals.json`.
- With a TSDoc comment added to an unexported function in `packages/core/src/render.ts`, the test failed and named it.
- No changed file guards trust or durability.
