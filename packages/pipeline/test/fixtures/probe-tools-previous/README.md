# A probing store from main's code before probes could run pinned tools

Recorded at `25fd238d`, `main` before the pull request for [issue #725](https://github.com/melian-agent/melian/issues/725). There the lens task is at version 10, the lens document at version 1 and the probe-rerun task at version 1, and no probing environment names `tools`. `capture.mjs` is `../probing-v10/capture.mjs` with its first comment changed. It also records each stored environment and the probe-rerun task's ID and version. It was copied to the root of a detached worktree of that commit, with its own `npm ci --ignore-scripts`, and run as `node --conditions=@melian-agent/source capture.mjs <directory>`. That commit's own `reviewChangeset` wrote the store, on fake models and a sandbox that runs probes unconfined. No stored shape was assembled by hand.

`state.sqlite` is the closed store. `recorded.json` holds the commits, the lens task's ID, version, probing environments and result, the probe-rerun task's ID, version and environments, and the lens's record, as that commit wrote them.

The reopen test reads each stored environment through the current definitions, and creates a live task of each older version from the stored input to show the current build migrates it with the input intact.
