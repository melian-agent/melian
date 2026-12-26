# LENS-13. Only `conventions` gets standards in Melian's lenses

Every other lens in `.melian/lenses/` sets `standards: false`. Melian's `standard` tier of checks is `fast, lens.correctness, lens.conventions`. A test fails if a tier runs lenses but none that reads standards.

Why: Standards were about 184,000 tokens a request, and 1 of 65 findings cited one. [PR #532](https://github.com/melian-agent/melian/pull/532)'s round fell from $7.86 to $3.56.

Decided: maintainer 2026-11-18 (design only if its goldens hold, which they did) and 2026-11-20 (the `standard` tier), both (cs), [issue #580](https://github.com/melian-agent/melian/issues/580)

Serves: [promise 1](../promises.md).
