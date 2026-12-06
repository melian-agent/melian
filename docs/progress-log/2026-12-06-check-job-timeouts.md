# The check workflow's jobs have a time limit

The jobs in `.github/workflows/check.yml` set no `timeout-minutes`, so GitHub's default of six hours applied. On [pull request #678](https://github.com/melian-agent/melian/pull/678), a test that never ended held three runners for up to two and a half hours each on 2026-12-06, until the maintainer cancelled the runs. GitHub serves no log for a job that is still running, so nobody could see which test it was until then.

`check` and `test (macos, 24)` now stop at 30 minutes; the slowest of the last 25 green runs took 8.7 minutes. `check (macos, 24)`, which only reads the other jobs' results, stops at 5. A job that reaches its limit fails, and its log is readable at once.

The maintainer approved the change on 2026-12-06, in the coordinator's session ("timeout yes"). It changes no code, and no file here guards trust or durability.

Coordinator: a round on 8ea3a8747 found that no test asserted the three limits, so deleting one passed the gate. `scripts/check-workflow.test.mjs` now asserts each job's limit. Run by hand at that head: it fails with the Linux limit removed, with the macOS limit raised to 300, and with the comparison job's limit removed.
