# Give the Intel test runner room to finish

[Issue #996](https://github.com/melian-agent/melian/issues/996) tracks [timeouts across branches](https://github.com/melian-agent/melian/actions/runs/53021678413). The workspace and sweep suites that approached five seconds and the Codex setup hook now get a minute. In the CLI size test, comparing 1 MiB took 4,754 ms locally against 113 ms for setup and the first read. Comparing all the bytes as one Base64 string took 56 ms with the same 30-second limit. The pipe test now allows 20 seconds for a probe whose child holds the pipe for 60. Removing the runner’s one-second fallback in a disposable copy made the probe time out at 30 seconds and failed the test. No production limit changed.

## Two more failures on Intel

[The follow-up on #996](https://github.com/melian-agent/melian/issues/996#issuecomment-8265906194) found a workspace test outside the suites we changed and a Git command that expired before the sweep reached the locked ref. Both macOS Vitest commands now give tests and hooks a minute by default. Linux and explicit suite limits stay as they were.

The locked-ref test now uses the store’s usual 120 seconds instead of two. Git still has to fail to remove the ref, and the sweep must name it. The other opens in the listed files already have 120 seconds or use a controlled clock to test expiry.
