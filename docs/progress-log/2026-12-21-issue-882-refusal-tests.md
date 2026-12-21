# Two tests of the refusal before the wrap

[Pull request #884](https://github.com/melian-agent/melian/pull/884), for [issue #882](https://github.com/melian-agent/melian/issues/882). The sixth pass, after [the fifth](2026-12-21-issue-882-authority.md). It changes tests alone.

The Actions round on [7dcafa3a5](https://github.com/melian-agent/melian/commit/7dcafa3a51b802325b2f7204f3f57f891a072253), [run 50740094760](https://github.com/melian-agent/melian/actions/runs/50740094760), set `melian/review` to success with two P3 findings of untested behaviour in the refusal `start()` makes just before the wrap:

- 7de3277bfef979b6: no test changed the home directory while the sandbox was opening, so the check could move above `await sandbox.open()` and ask about a stale home.
- ddc81cfd1ae39c8d: no test checked that a refused command still closes the session it opened and removes its scratch, so `this.#session = true` could move below the check.

Each mutation was applied by hand. Under each, the two existing refusal tests pass, so both findings were real. The new tests fail under them:

- Check moved above the open: `expected [ 'open', 'wrap' ] to not include 'wrap'`.
- Session marked after the check: `expected [ 'open' ] to deeply equal [ 'open', 'close' ]`, for a close that succeeds and for one that fails.

Unmutated, all three pass, and `sandbox-workspace.test.ts` passes 212 tests. The test of a changed home expects the refusal to name `~/.claude/debug` under the new home too: the deny list was built under the old one, and the check before the wrap catches what that list missed.
