# A version-8 verification task input, for the version-9 reopen

`v8.json` is the first verification wave's task, recorded by main at `8a305679`, which stores version 8, before a carried report named what changed since it and the answers it had. It was recorded with the same `capture.ts` and the same command as `../verification-v4-main/`, whose README holds the script, in a worktree of that commit. That commit's own `reviewChangeset` stored the task on fake models, and `Harness.getTask` read it back. No stored shape was assembled by hand.

`test/verification-v9-reopen.test.ts` creates the input under a version-8 token, reopens it under the current definition, and expects its input intact and the task ended aborted with no model asked, since this build did not create it. It also creates a version-9 task and expects a build that knows version 8 to leave it alone.
