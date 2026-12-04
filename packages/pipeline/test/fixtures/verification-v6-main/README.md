# A version-6 verification task input, for the version-7 reopen

`v6.json` is the first verification wave's task, recorded by main at `b98d4fad`, which stores version 6 and names the build that created the task. It was recorded with the same `capture.ts` and the same command as `../verification-v4-main/`, whose README holds the script, in a worktree of that commit. That commit's own `reviewChangeset` stored the task on fake models, and `Harness.getTask` read it back. No stored shape was assembled by hand.

`test/verification-v7-reopen.test.ts` creates the input under a version-6 token, reopens it under the current definition, and expects its input intact and the task ended aborted with no model asked, since this build did not create it.
