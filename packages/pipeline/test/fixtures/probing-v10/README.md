# Version 10 of the lens task, from main's code before issue #497

Recorded at `b8931fe7`, `main` before the pull request for [issue #497](https://github.com/melian-agent/melian/issues/497), whose lens task is at version 10 and whose probing outcome has neither `unprobed` nor `unplanned`. `capture.mjs` is `../probing-v2/capture.mjs` with its first comment changed. It was copied to the root of a worktree of that commit, with its own `npm ci --ignore-scripts`, and run as `node --conditions=@melian-agent/source capture.mjs <directory>`. That commit's own `reviewChangeset` wrote the store, on fake models and a sandbox that runs probes unconfined. No stored shape was assembled by hand.

The prober runs one probe for attack 1, which exits 137 on its own, reports a finding resting on it, and skips attack 2.

`state.sqlite` is the closed store. `recorded.json` holds the commits, the lens task's ID, version and result, and the lens's record, as that commit wrote them.

The reopen test opens a copy with the current code. It expects the stored outcome to read as main wrote it: no finding resting on no probe, a plan recorded, and the same note.
