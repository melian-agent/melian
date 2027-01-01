# Issue #1018: two faults of the macOS checks

[Issue #1018](https://github.com/melian-agent/melian/issues/1018) is for two faults that failed good pull requests.

**The wrong report.** On [pull request #1008](https://github.com/melian-agent/melian/pull/1008), `test (macos, 26)` failed, and passed when run again. `check (macos, 26)` then compared the first attempt's report and failed.

| Attempt | Uploaded, UTC | Artefact ID |
| --- | --- | ---: |
| 1, failed | 03:32:39 | 18379195482 |
| 2, passed | 03:43:43 | 18378739519 |

GitHub's library, `@actions/artifact` 6.3.1, sorts artefacts of one name by ID and calls the highest the newest. The second attempt's ID was lower. So each job now passes on the ID of the report it uploaded, and `check (macos, 26)` downloads that one. A rerun of one job keeps the other's ID.

Both reports are kept for 30 days, not one. GitHub reruns a job for 30 days, so a rerun of the macOS jobs alone always finds the Linux report. Together they are about 0.7 MB.

**The npm registry.** The sandbox test that reaches the registry failed whenever the runner could not connect in time. It now asks up to three times, and tells two cases apart:

- **The sandbox refused:** the connection failed with `EPERM` or `EACCES`, or in another way that the same request outside the sandbox does not. The test fails.
- **Nobody answered:** timeouts and resets. The test passes, and writes to standard error that this run shows nothing of TLS.

Another test runs under the profile with the network denied, and then with only the name lookup denied, and sees each one fail. That one needs no network.
