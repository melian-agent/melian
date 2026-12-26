# TOOLING-6. `dist/` exists only to publish

AGENTS.md, Learnings, states the rule: nothing in development reads `dist/`, and `packages/cli/bin/melian.js` runs the source. Decided 2026-10-05 (who is not recorded), because a stale `dist/` silently ran old code in self-reviews. [STATIC-17](2026-12-26-a-test-that-reloads-a-module-imports-it-by-a-literal-path.md) has the two exceptions to the ban on `await import()`.

Serves: none; it says how the team works.
