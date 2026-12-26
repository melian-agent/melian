# Issue 880: the next workspace clears what a dead run left

For [issue #880](https://github.com/melian-agent/melian/issues/880) and [issue #920](https://github.com/melian-agent/melian/issues/920). It also closes [issue #788](https://github.com/melian-agent/melian/issues/788), with its three small limits named. [The decision](../decisions/2026-12-25-the-next-workspace-clears-what-a-dead-run-left.md) holds the rules and why.

- **Built:** each open ends the containers of a dead run on Linux and removes its folders. Melian asks git for a head's size, and the disk for room, before it writes a head or a copy.
- **Reused:** `Owner`, which the state store uses to tell a dead process's leftovers, moved from `state-git` to `core`.
- **Left out by ruling:** a deleted file a command still writes keeps today's floor of 2 GiB. The maintainer ruled "920 leave it" on 26 December 2026, his time.
- **Parked:** counting memory across several Melians, on [issue #840](https://github.com/melian-agent/melian/issues/840).

A fresh reader was given only the promises page and the plan before any code, as [the page](../promises.md) asks. [Its answer](https://github.com/melian-agent/melian/issues/880#issuecomment-8076455280) merged two parts into one, questioned the part he then ruled out, and found that a tree of empty folders would never have ended the count.

The size of a workspace is an option of `Workspace.open` and not yet a key of `melian.yaml`. No review opens a workspace until [issue #780](https://github.com/melian-agent/melian/issues/780), so a key would be read by nothing.

## Runs

The real suites passed in a cloud session on 2026-12-25: Docker 29.9.3 with gVisor, 12 of 12, and sandbox-runtime as an unprivileged user, 28 of 28. Each kills a real Melian mid-command and opens another workspace.

## Mutants

[The inventory](2026-12-25-issue-880-what-a-dead-run-left-mutants.json) covers `36c7691e9...f25a50e9f`: 158 mutants, 154 killed and 4 equivalent. Each kill ran alone against its named test, and all 38 named tests pass unmutated at `f25a50e9f`. A first run found five guards no test held and four that nothing needed, which are gone.

`sandbox-workspace.ts` sends signals, so the enumerator lists none of its mutants. Its changed lines were proved by hand with three: that a command outlives Melian, the folder's prefix, and the directory it is made in. Each failed its named test in `sandbox-workspace.test.ts`.
