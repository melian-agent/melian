# [Issue #1018](https://github.com/melian-agent/melian/issues/1018): two faults of the macOS checks

Both failed good pull requests.

**The wrong report.** On [pull request #1008](https://github.com/melian-agent/melian/pull/1008), `test (macos, 26)` failed, and passed when run again. `check (macos, 26)` then compared the first attempt's report and failed.

| Attempt | Uploaded, UTC | Artefact ID |
| --- | --- | ---: |
| 1, failed | 03:32:39 | 18379195482 |
| 2, passed | 03:43:43 | 18378739519 |

Of artefacts with one name, GitHub's library keeps the one with the highest ID and calls it the newest. The second attempt's ID was lower. So each attempt's report now has a name of its own, such as `linux-vitest-report-2`. Each job passes its name on, and `check (macos, 26)` downloads those two. A rerun of one job keeps the other's name.

The first fix passed on the ID instead, and a rerun of it passed. Codex's review and the review of record both found that it failed for the two IDs above, since the download drops the lower ID before it looks for the one asked for. The review of record ran the action itself to show it. The rerun had passed because its new ID happened to be the higher.

Both reports are kept for 30 days, not one. GitHub reruns a job for 30 days, so a rerun of the macOS jobs alone always finds the Linux report. Together they are about 0.7 MB.

**The npm registry.** The sandbox test that reaches the registry failed whenever the runner could not connect in time. It now asks up to three times, and tells two cases apart:

- **The sandbox refused:** the connection failed with `EPERM` or `EACCES`. Or it failed in another way, such as a name that does not resolve, and failed so again after the same request outside the sandbox was answered. The test fails.
- **Nobody answered:** timeouts, resets, and anything that fails outside the sandbox too. The test passes, and writes to standard error that this run shows nothing of TLS. It does not skip, since `check (macos, 26)` takes a skip for a test that never ran.

Each try ends after ten seconds. Node waits for a name lookup whatever limit the request has, so the parent ends it.

Another test runs under the profile with the connection denied, and then with only the name lookup denied, and sees each one fail. That one needs no network.
