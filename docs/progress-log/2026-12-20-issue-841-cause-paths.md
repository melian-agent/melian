# [Issue #841](https://github.com/melian-agent/melian/issues/841): only a finding's cause paths count towards a revert

[Pull request #847](https://github.com/melian-agent/melian/pull/847), for [issue #841](https://github.com/melian-agent/melian/issues/841).

The maintainer ruled on 2026-12-20, "847 cause paths only", as the coordinator's comment on the pull request records. A path counts towards a revert unless every evidence location naming it, the finding's and its merged claims', has the role `context`. The finding's own file has no role, so it counts as a cause, as a path with no location does.

bd9990fd8 gives `FindingCitation` a `causes` list, and `Sighting.reverted` pays a finding off only when at least one of the paths put back is a cause. Every changed path must still be back at its base, context paths included, so a cause put back beside a context path still changed stays owed. The decision, `docs/design.md` and the identity guideline's cited row say the same.

Tests, each run first on the head before the fix:

- A revert of a file cited only as context keeps the finding owed. On 85cd4a4d6 it failed with `covered` where `changedFinding` was expected. The verifier's end-to-end case, added in d520e47f8, failed the same way there.
- A file cited both as context and as a cause pays off, and so does the finding's own file when the finding has no evidence. Both pass on the old head, where every path counted. They guard the new code against counting too few paths.
- 6c5a3fc24 adds a cause file and a context file both put back, which pays off. It kills the mutant that requires every changed path to be a cause.

The fix broke two payoff cases that reverted a file cited only as context: the verifier's, which the mutant run found failing unmutated, and the CLI's in `packages/cli/test/coverage.test.ts`, which the gate found. Each now cites that file as a cause. `file-coverage.ts` is reached by the lens and the verifier, so their recorded code hashes move, and every lens run and verification is asked again once.

Mutants of bd9990fd8, enumerated over 85cd4a4d6...bd9990fd8 with `--claims-in` for `coverage-reader.ts` and `file-coverage.ts`, are in [the ninth inventory](2026-12-20-issue-841-fix-mutants-9.json). A scratch runner applied each at 6c5a3fc24, whose source lines are those of bd9990fd8, and ran its named test alone, after that test passed unmutated. The runner's first pass left one file's mutant applied while it mutated the other, so every result comes from a second pass that restores each file after each mutant. Of the 29, 27 were killed, one by the case 6c5a3fc24 added. Two are equivalent: the `["Stryker was here"]` fallbacks for absent evidence on line 102 of `file-coverage.ts` put a string in the locations, which has no file, so the check gives the answer the empty fallback gives.
