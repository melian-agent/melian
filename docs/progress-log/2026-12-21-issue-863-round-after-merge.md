# Issue 863: the round after merging main

[Pull request #869](https://github.com/melian-agent/melian/pull/869), for [issue #863](https://github.com/melian-agent/melian/issues/863).

The pull request conflicted with `main` once [pull request #802](https://github.com/melian-agent/melian/pull/802) and [pull request #872](https://github.com/melian-agent/melian/pull/872) landed. The merge, `0aa7dc161`, took `main`'s text for the plan's step 50 and added this pull request's two sentences, and regenerated `code-hashes.ts`. It changed none of the pull request's own lines.

The Actions round on that head raised two new acknowledge findings in `packages/pipeline/src/docker-runsc.ts`:

- No real-binary test held the 30-second default deadline: replacing it with `Math.min(timeout, 3_000)` passed every test. A binary that answered after four seconds under the default first stood in (`d0f31f754`). The next round showed `Math.min(timeout, 5_000)` still passed. A spy on `setTimeout` now asserts that a real run with no timeout schedules its deadline at exactly 30,000 ms. It fails with the delay capped at 5,000, with a default of 29,999 and with the timer deleted, and passes unmutated.
- Past 64 KiB of output, `execFile`'s own bound ends the binary alone, so a child it started runs on. [The runsc decision](../decisions-archive/2026-12-20-docker-runs-runsc-only-at-an-absolute-path.md) names this as a third limit under "The deadline" (`f67a1e2ba`). The maintainer ruled on 2026-12-21, in the coordinator's session, "869 output limit named", and [issue #888](https://github.com/melian-agent/melian/issues/888) builds one capped runner for this caller and those in six other files.
