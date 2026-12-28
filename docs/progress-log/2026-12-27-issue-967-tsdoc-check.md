# The gate checks where TSDoc is allowed

For [issue #967](https://github.com/melian-agent/melian/issues/967), as [the decision](../decisions/2026-12-27-the-gate-checks-where-tsdoc-is-allowed.md) sets out.

- `scripts/check-tsdoc.mjs` finds TSDoc on code no package exports, by asking the compiler. Its test runs in the gate's Vitest run and takes about three seconds on this repository.
- It found 450 breaches. 22 were in test files that no open pull request touches, and are plain comments now. The other 428 are listed in `.tsdoc-internals.json`. [Pull request #944](https://github.com/melian-agent/melian/pull/944), which merged first, added one more, so the list holds 429.
- The first reviews found that it called an inherited member of an exported type internal, that the list could grow in the change that broke the rule, and that a function with no braces hid a comment. Each has a test that failed first. The review of those fixes found that a comment inside a function passed again when an exported type was made from what the function returns, and that has one too.
- With a TSDoc comment added to an unexported function in `packages/core/src/render.ts`, the test failed and named it.
- No changed file guards trust or durability.
