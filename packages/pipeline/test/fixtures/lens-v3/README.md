# Version 3 of the lens document, from main's code before [issue #983](https://github.com/melian-agent/melian/issues/983)

Recorded at `de9538c0`, `main` before a lens could be shown only a file's new lines, whose `melian.lens` document is at version 3. `capture.mjs` was copied to the root of a worktree of that commit and run as `node --conditions=@melian-agent/source capture.mjs <directory>`. That commit's own `reviewChangeset` wrote the store, on fake models. No stored shape was assembled by hand.

The lens reads one file's diff whole, and the first two of the other's five rows. It is told of the second, and reads no more.

`state.sqlite` is the closed store. `recorded.json` holds the commit, the lens's conversation, and what its document says it read, as that commit wrote them.
