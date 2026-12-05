# Issue #636: merging main after the lens rewrite

[Pull request #648](https://github.com/melian-agent/melian/pull/648) merged `main` at `b8931fe7f`, after [pull request #659](https://github.com/melian-agent/melian/pull/659) rewrote the lens instructions. Only `code-hashes.ts` conflicted, and it was regenerated. The verdict document stays at version 17 here, against 16 on main, and the findings document at 12 on both.

The merge changed one file this branch claims mutants in, `packages/pipeline/src/review.ts`, away from the claimed lines. Its 12 claims from fix pass 5, proved at `cdad611d4`, were rerun on the merged tree before it was committed, each carried by git's line map, three lines down, with the replaced text checked. Each named test collected one test, passed unmutated and failed mutated. [The runs](2026-12-04-issue-636-merge-lens-rewrite-mutant-runs.json) record them.

No document of this branch quotes the lens instructions or the trust floor's wording that the rewrite changed.
