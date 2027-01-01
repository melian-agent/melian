# Report the probe host’s early exit

In [the failed job](https://github.com/melian-agent/melian/actions/runs/53095356294/job/164416002543) the helper exited before it could identify its runner. Waiting only for a line hid the error for five minutes. The new regression timed out before the fix. A second case showed that an unfinished line could hide the diagnostic too.

The test now waits for a complete line or the helper’s close. It reports stderr after the pipes drain. Exit 1 with the sandbox’s exact bash lookup error gets two more starts at most. A slow lookup could explain the message, but the job did not measure it. No other macOS suite waits for a helper’s first line. The CPU limit and the test’s deadline stay as they were.

The review found that a live host could end its own runner and make the CPU-limit test pass. Removing the kill now fails the assertion on the child’s exit signal. The test keeps its own cleanup in case that happens. Letting any line containing the bash message trigger a retry also fails two tests. With both changes undone all eight helper cases passed.

A ninth case pauses the helper’s stderr until the process exits. With the listener moved from close to exit the test received an empty diagnostic. With close restored it received the last message. This needs no clock delay or second child.
