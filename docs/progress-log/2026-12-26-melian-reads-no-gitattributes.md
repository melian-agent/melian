# Melian reads no .gitattributes

By [the decision](../decisions/2026-12-26-melian-reads-no-gitattributes.md), stacked on [pull request #931](https://github.com/melian-agent/melian/pull/931).

- `withoutAttributes(commit)` in `packages/core/src/git.ts` gives the git option. The diff, the rename lookup, the line map, the searches and both static checkouts pass it. `LineMap.between`, `movedPaths` and the searches no longer take a commit for attributes.
- `packages/core/test/no-attributes.test.ts` holds it for a diff, a search, a line map and a rename, in a SHA-1 and a SHA-256 repository. `static.test.ts` holds it for a tool's checkout, under an encoding, a line ending and a filter. Each failed on the old code.
- Tests that held the old rule in `line-map`, `moved-paths`, `revision`, `dismissed-code` and `coverage-reader` now hold the new one.
- `scripts/enumerate-mutants.test.mjs` made a source file binary by a mark. It is now binary by its content.
- `scripts/merge-base-reads.test.mjs` tests both Biome rules, and that each file `biome.json` excuses still needs it.

[2026-12-26-melian-reads-no-gitattributes-mutants.json](2026-12-26-melian-reads-no-gitattributes-mutants.json) holds the 32 generated mutants of six files: 31 killed, each run alone against its named test, and one equivalent. Stryker makes none of `git.ts` and `static.ts`, which send signals, or of the option itself. So I took the option out by hand at each of its eight uses, and each fails a test. A wrong digit in an empty tree's ID changes nothing: git reads no attributes from a tree it does not hold.
