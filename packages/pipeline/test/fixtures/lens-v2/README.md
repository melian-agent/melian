# Version 2 of the lens document, from main's code before [issue #564](https://github.com/melian-agent/melian/issues/564)

Recorded at `94e97e4e`, `main` before the pull request for [issue #635](https://github.com/melian-agent/melian/issues/635) and its group, whose `melian.lens` document is at version 2 and whose lens task is at version 11. `capture.mjs` was copied to the root of a worktree of that commit and run as `node --conditions=@melian-agent/source capture.mjs <directory>`. That commit's own `reviewChangeset` wrote the store, on fake models and a sandbox that runs probes unconfined. No stored shape was assembled by hand.

The plan holds five attacks on one defect. The prober's five probes each exit 137, and it reports one finding five times, once on each probe.

`state.sqlite` is the closed store. `recorded.json` holds the commits, the lens task's ID, version and result, the prober's conversation, its document's `spend`, and the lens's record, as that commit wrote them.
