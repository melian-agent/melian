# STATIC-17. A test that reloads a module imports it by a literal path

This is about Melian's own tests. A test may call `vi.resetModules()` and then `await import()` with a literal path, inside the test. That puts code which runs at load under the test. It is the second exception to the ban on `await import()`, beside `packages/cli/bin/melian.js`. Never use `vi.importActual` or a computed path for this.

Why: Vitest's `related` filter follows only static imports and literal dynamic ones. With `vi.importActual`, a test file dropped out and its 16 mutants survived ([issue #169](https://github.com/melian-agent/melian/issues/169), [pull request #165](https://github.com/melian-agent/melian/pull/165)).

Decided: not recorded; builder work from [issue #169](https://github.com/melian-agent/melian/issues/169)

State: built (AGENTS.md Code)

Serves: none.
