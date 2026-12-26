# [Pull request 678](https://github.com/melian-agent/melian/pull/678): a lens reads a dependency's source

[Issue #674](https://github.com/melian-agent/melian/issues/674). [The decision](../decisions-archive/2026-11-29-a-lens-reads-a-dependency-the-head-pins.md) records the design and the maintainer's rulings of 2026-11-29.

## A defect the tests found

While proving the archive check, the builder found that npm's tar parser inflates a gzip or zstd layer inside the outer gzip itself, and no option stops the gzip case. A 32 MB archive could then unpack to gigabytes in memory before the size bound saw it. Commit c762fd5ba refuses an archive whose inflated bytes start with gzip's magic, and turns the parser's zstd sniffing off.

Two tests in `packages/pipeline/test/npm-source.test.ts` failed at daf8c932c and pass at c762fd5ba:

- "refuses an archive compressed twice, before inflating its inner layer" timed out at 9 seconds, still inflating a 3 GiB inner file.
- "refuses an archive whose tar is compressed with zstd inside its gzip" served the package as vouched, where it expected `unsafeArchive`.

Two later tests pin the magic check to both bytes: an archive whose tar starts with only the first byte, or only the second, is served.

## Mutants

`node scripts/enumerate-mutants.mjs 90c90a14...c762fd5ba --json --limit 10000` lists 1,111 mutants, none omitted: 848 generated and 263 ignored by configuration. The commits after c762fd5ba change tests alone.

- 810 are killed. Each ran against one named test that passed unmutated, with exactly one test collected, and failed with the mutant. Two mutants on the archive check's loop, at `npm-source.ts` line 293, make it never end; their test ran under a 180-second limit, and every process it started was ended by its recorded pid.
- 38 are equivalent, each with its reason in the inventory.

Proofs made before c762fd5ba name the line their code held then; the inventory gives each mutant its line at c762fd5ba. The rows are in `2026-11-29-pr-678-dependency-source-mutants.json`, and the runs in `-mutant-runs.json` beside this entry.
