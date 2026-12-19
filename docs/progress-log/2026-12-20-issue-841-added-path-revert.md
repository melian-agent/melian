# [Issue #841](https://github.com/melian-agent/melian/issues/841): a cited file the change added has no base to go back to

[Pull request #847](https://github.com/melian-agent/melian/pull/847), for [issue #841](https://github.com/melian-agent/melian/issues/841).

The rounds on 8dc967162 found that the revert rule counted a cited file the change added as put back once its path was gone. The sighting stored that file with no base entry, and an absent path reads the same. So renaming such a file, which keeps its code in the change under another name, paid the finding off.

- **Failing tests first.** Two new T11 cases, an added cited file deleted and one renamed, failed at 8dc967162 with `a.ts correctness: covered` where `changedFinding` was expected. With `reverted` refusing a path whose cited base is null, both pass at 40aefdb26.
- **The injection guard had no test that a revert reached.** T20 rewrote its file and the dismissed merged case of T15 did too, so neither failed without `!this.citation.injection`. A new T20 case, a lifted injection whose cited file is put back, and a new T15 case, a dismissed merged finding with an injection claim whose cited file is put back, each fail with the guard removed and pass with it.
- **A revert pays off with no later read.** A new T11 case holds only the sighting's own run, and its file reads covered.
- **The decision** says an added cited file deleted or renamed is no revert, names condition 2 rightly, and splits an overlong sentence. The design and the identity guideline's cited row say the same.

Mutants of 40aefdb26, enumerated over 8dc967162...40aefdb26 with `--claims-in packages/pipeline/src/coverage-reader.ts`, are in [the seventh inventory](2026-12-20-issue-841-fix-mutants-7.json). A scratch runner applied each and ran its named test alone, after that test passed unmutated, at 40aefdb26. All 13 were killed, one by the new deletion case. 8bf59a4cb changes tests and the decision only.

Left for the maintainer: a revert of a path the finding cites only as context, while the finding's own file stays as sighted, still pays the finding off. The coordinator holds the question.
