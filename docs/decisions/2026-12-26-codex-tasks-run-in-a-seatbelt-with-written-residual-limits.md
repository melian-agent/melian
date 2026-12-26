# TRUST-6. Codex tasks run in a seatbelt with written residual limits

This is about building Melian. A seatbelt is the macOS sandbox that `scripts/codex-sandboxed.sh` puts around a Codex task. The sandbox stops a task from creating a git repository, except in its own temporary directory for the run. That exception stays. The host treats everything in the task's worktree and scratch directory as untrusted until a pull request has reviewed it. The host "never runs git inside a directory a task created".

Why: In round 16 on [pull request #74](https://github.com/melian-agent/melian/pull/74), a repository built in the temporary directory and renamed into the worktree evaded the rules that deny `.git`.

Decided: not recorded; the file records that the maintainer dismissed round 16's finding under this rule, undated; the coordinator confirmed on 2026-12-26 that these limits stand as written

Serves: none.
