# Issue 863: the round after merging main

[Pull request #869](https://github.com/melian-agent/melian/pull/869), for [issue #863](https://github.com/melian-agent/melian/issues/863).

The pull request conflicted with `main` once [pull request #802](https://github.com/melian-agent/melian/pull/802) and [pull request #872](https://github.com/melian-agent/melian/pull/872) landed. The merge, `0aa7dc161`, took `main`'s text for the plan's step 50 and added this pull request's two sentences, and regenerated `code-hashes.ts`. It changed none of the pull request's own lines.

The Actions round on that head raised two new acknowledge findings in `packages/pipeline/src/docker-runsc.ts`:

- No real-binary test held the 30-second default deadline: replacing it with `Math.min(timeout, 3_000)` passed every test. A binary that answers after four seconds under the default now must succeed. With that mutant applied the new test fails and the old default test passes (`d0f31f754`).
- Past 64 KiB of output, `execFile`'s own bound ends the binary alone, so a child it started runs on. [The runsc decision](../decisions/2026-12-20-docker-runs-runsc-only-at-an-absolute-path.md) names this as a third limit under "The deadline", awaiting the maintainer's answer: name it, or fix it (`f67a1e2ba`).
