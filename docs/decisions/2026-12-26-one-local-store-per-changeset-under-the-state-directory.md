# STORAGE-1. One local store per changeset, under the state directory

Melian keeps one Pi Durable store for each changeset, the change under review. Pi makes the IDs of the model conversations in it. The stores live under `MELIAN_STATE_DIR`, by default the git directory that all of a clone's worktrees share. Storage can be swapped, behind ports in core.

Why: One writer per changeset. A lens's conversation ends with its task. A sandboxed host may not write under `.git`.

Serves: [promise 9, 20](../promises.md).
