# Two tests of the refusal before the wrap

[Pull request #884](https://github.com/melian-agent/melian/pull/884), for [issue #882](https://github.com/melian-agent/melian/issues/882). The sixth pass, after [the fifth](2026-12-21-issue-882-authority.md). It changes tests alone.

The Actions round on [7dcafa3a5](https://github.com/melian-agent/melian/commit/7dcafa3a51b802325b2f7204f3f57f891a072253), [run 50740094760](https://github.com/melian-agent/melian/actions/runs/50740094760), set `melian/review` to success with two P3 findings of untested behaviour in the refusal `start()` makes just before the wrap:

- 7de3277bfef979b6: no test changed the home directory while the sandbox was opening, so the check could move above `await sandbox.open()` and ask about a stale home.
- ddc81cfd1ae39c8d: no test checked that a refused command still closes the session it opened and removes its scratch, so `this.#session = true` could move below the check.

Each mutation was applied by hand. Under each, the two existing refusal tests pass, so both findings were real. The new tests fail under them:

- Check moved above the open: `expected [ 'open', 'wrap' ] to not include 'wrap'`.
- Session marked after the check: `expected [ 'open' ] to deeply equal [ 'open', 'close' ]`, for a close that succeeds and for one that fails.

Unmutated, all three pass, and `sandbox-workspace.test.ts` passes 212 tests. The test of a changed home expects the refusal to name `~/.claude/debug` under the new home too: the deny list was built under the old one, and the check before the wrap catches what that list missed.

## The order of reads, and what else no test decided

The Actions round on [8eaaca4b3](https://github.com/melian-agent/melian/commit/8eaaca4b3688eb9ca9dd5e7bc6983c379426a705), [run 50744157008](https://github.com/melian-agent/melian/actions/runs/50744157008), set `melian/review` to success with one P3 finding on the same line, 7de3277bfef979b6, of a new gap: every refusal test opened `~/.npm/_logs` alone, so a check of the first read only would pass them. It was the second round running to find a test gap in this refusal, so, at the coordinator's request, the pass also listed what else about it no test decided:

- The order of reads. The refusal test now runs with `_logs` alone, after `~/.npm`, before it, and after `~/.npm/_logs2`.
- An empty list. A workspace that reads nothing opens and wraps.
- The message naming each directory. The test of a changed home now asserts the whole message, which names `_logs` and `~/.claude/debug` under the new home. Two unsafe reads cannot be opened, since no workspace may read `~/.claude`.
- The error. The refusal test asserts its code, `unavailable`, its whole message, and that nothing was spawned.

Each mutation was applied by hand:

- A check of the first read only passes the old tests and fails two of the new orders.
- A check of the last read only fails every refusal test.
- A message naming only the first directory fails the test of a changed home: `expected [Function] to throw error including 'sandbox-runtime would make …/later/.npm/_logs and …/later/.claude/debug writable'`.

Unmutated, `sandbox-workspace.test.ts` passes 216 tests.

## A limit the decision overstated

The Actions round on [e66af05f0](https://github.com/melian-agent/melian/commit/e66af05f0aab4bffdb6edaba932ba6dfcd605cc2), [run 50748052281](https://github.com/melian-agent/melian/actions/runs/50748052281), set `melian/review` to success with one P3 finding, 2feba214edc36c3e. The decision said a command reads the host's npm or Claude logs only when its workspace reads them. That is not so. With `~/.npm` opened and no `_logs` at the wrap, the denial mounts nothing, and a log folder the host first makes while the command runs is readable through the `~/.npm` bind. It is never writable. At the coordinator's choice, the decision drops the claim and names the limit under what remains, with why Melian does not make the folder itself: that writes to the host and is a new mechanism.
