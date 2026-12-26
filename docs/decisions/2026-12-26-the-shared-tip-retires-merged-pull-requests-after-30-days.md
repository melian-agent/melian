# STORAGE-19. The shared tip retires merged pull requests after 30 days

The tip of `melian/state` keeps the records of every open pull request, and of those merged in the last 30 days, by GitHub's `merged_at`. It also keeps those of every pull request closed without merging, until [issue #641](https://github.com/melian-agent/melian/issues/641) adds a mark that carries them over.

`GitRecordStore.retire(seen, merged)` removes, in one commit that only removes, the folders that `merged` names. Each must hold records alone, with a tree ID that has not changed. It is the one call that works past the limits.

The job that retires runs no pull request's code. It asks GitHub, never a record, what merged. Melian warns past half of any limit. A reader asked for retired records says they are archived, and names the commit that removed them.

Why: About 270 rounds a week would reach the limit of 65,536 entries in nine weeks, and past a limit every call fails.

Decided: maintainer 2026-11-21 and 2026-11-22 (cs), [issue #617](https://github.com/melian-agent/melian/issues/617), [PR #639](https://github.com/melian-agent/melian/pull/639); keeping closed, unmerged ones until [issue #641](https://github.com/melian-agent/melian/issues/641) is built coordinator 2026-11-22, then maintainer 2026-12-26 (cs)

State: partly built (`retire`; no workflow or command)

Serves: [promise 8](../promises.md).
