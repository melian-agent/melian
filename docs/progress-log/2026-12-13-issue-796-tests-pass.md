A tests-only pass on [pull request #801](https://github.com/melian-agent/melian/pull/801), for [issue #796](https://github.com/melian-agent/melian/issues/796), answers five acknowledge findings of the host round on 5e87e5a1b, each a missing test on trust code. No source line changed. Each mutant below was run by hand at 11db3bbe1 against its new test alone: the test passed unmutated, and it failed mutated.

- Doctor prints no removal command for a machine name with one hex digit too few, or with letters past f (2d7183761, finding 813893f364362f2f). Mutant: `made.machine` widened to `/^melian-ws-[a-z0-9]{1,16}$/`; both tests fail.
- The same two cases for a network name (2d7183761, finding 20da1e1a2bfa53e3). Mutant: `made.network` widened the same way; both tests fail.
- The adapter takes a network name of 64 characters after its prefix and refuses one of 65 (8f2a896e5, finding b181f7f1e0b4ad6b). Mutants: the bound at `{1,63}` and at `{1,65}`; the test fails under each.
- After a refused delete, a listing that exits 0 but holds `[{}]` counts as still listed, so close fails (8f2a896e5, finding 4bb4279e39cd8745). Mutant: the listing parsed with `JSON.parse` in place of `listedEntries`; the test fails.
- A prepare closes its network when a command cannot be started with a plain `Error`, and when a command's wait rejects with one (11db3bbe1, finding 3cb4056b3f3ab61a). Mutant: close only when `failure === undefined || failure.error instanceof WorkspaceError`; both tests fail.

The close-waits test now releases its held operation in its `finally` as well (11db3bbe1), so a failed assertion cannot leave the operation waiting, as an advisory of the same round asked.
