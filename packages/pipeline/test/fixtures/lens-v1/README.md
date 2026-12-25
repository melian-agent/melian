# Version 1 of the lens document, from main's code before issue #738

Recorded at `25fd238d`, `main` before the pull request for [issue #738](https://github.com/melian-agent/melian/issues/738), whose `melian.lens` document is at version 1 and records no diff read. `capture.mjs` was copied to the root of a worktree of that commit and run as `node --conditions=@melian-agent/source capture.mjs <directory>`. That commit's own `reviewChangeset` wrote the store, on fake models. No stored shape was assembled by hand.

The change modifies `src/b.ts` and adds `src/d.ts`. The correctness lens reads lines 1 and 2 of `src/b.ts` with `read_file`, and ends.

`state.sqlite` is the closed store. `recorded.json` holds the commits, the lens's conversation, its `melian.lens` document, and its telemetry stage, as that commit wrote them.

The reopen test opens a copy with the current code and reads the document as that commit wrote it.
