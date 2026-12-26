# A version-7 verification task input, for the version-8 reopen

`v7.json` is the first verification wave's task, recorded by main at `a318e050`, which stores version 7, before a candidate could carry an earlier round's report. It was recorded with the same `capture.ts` and the same command as `../verification-v4-main/`, whose README holds the script, in a worktree of that commit. That commit's own `reviewChangeset` stored the task on fake models, and `Harness.getTask` read it back. No stored shape was assembled by hand.

`test/verification-v9-reopen.test.ts` creates the input under a version-7 token, reopens it under the current definition, and expects its input intact and the task ended aborted with no model asked, since this build did not create it. It also creates a version-8 task and expects a build that knows version 7 to leave it alone.
