# Each lens variant keeps its own sightings and reads

Built for [issue #828](https://github.com/melian-agent/melian/issues/828). The coverage reader keyed what stands by lens name alone. Two variants of one lens, a folder's and the root's, or one lens before and after its brief changed, shared every sighting and every read. One variant's standing sighting hid another's fallen one, so a file that owed a lens read as covered. Each variant also took the other's reads, so a file one variant covered owed the other `digest`. The coordinator chose the reviewer's option D on the issue, on 2026-12-15; that choice is not a ruling.

- **cd6b44d79.** Six of the reviewer's cases, and one for rule 6 at later heads. Five failed on `main`; the sixth, an absent variant's fallen sighting, passed, as the review expected. The rule 6 test shows a fixed finding keeps its file owed at every later head; the rule is left for the maintainer.
- **4df6eaed8.** A record now belongs to the present variant its version names, else the one whose digest it was shown the file under, else to every variant of its name. What stands is keyed by name and version, and only a fallen sighting raises `changedFinding`. Rows render with their version. No stored fact and no plan field changed.

- **c753341fa.** Three tests for the mutants that survived the first run: a variant with one standing and one fallen sighting of a finding, a record shown two files under two digests, and a record carrying another lens's version.

The inventory is [2026-12-15-issue-828-mutants.json](2026-12-15-issue-828-mutants.json), from `melian mutants list origin/main...HEAD --claims-in packages/pipeline/src/coverage-reader.ts` at c753341fa. `coverage-reader.ts` is the one changed file that guards trust: it decides which files a round may skip. It claims all 54 generated mutants: 48 killed by a test the fix commit added or changed, and 6 killed by a test c753341fa added. Five `StringLiteral` mutants on the render line are ignored by configuration.

A scratch runner applied each mutant at c753341fa, checked the source text it replaced, and ran its named test alone. Each named test passed unmutated first and collected exactly one test, and all 54 failed mutated.

Before the fix, a discovery run of the reader's and the CLI's coverage tests against each mutant found six survivors, which c753341fa's tests kill. The discovery run names tests only; the proof is the run above.
