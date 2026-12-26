# TOOLING-17. CI layout: Node 26 alone, Linux on 16 vCPU, macOS beside it

Linux `check (26)` runs on `blacksmith-16vcpu-ubuntu-2404` at Vitest's default workers, unsharded. `test (macos, 26)` runs beside it the files `scripts/macos-tests.json` lists: named suites whole, files with a test Linux skipped whole, and tagged files by `--tags-filter=macos`.

`check (macos, 26)` fails when a file holding a test Linux skipped is not on the list, when such a test did not pass on macOS, when a named suite or a tagged test did not run there, or when any macOS test failed. One limit is accepted: taking the tag off a test stops it running on macOS, and nothing fails. The list's `allowed` entries excuse named tests, each with a reason. There are 31: 15 need Apple's container tool, and 13 need Docker on gVisor. The round and review-group workflows run Node 26 too.

The workflow, the script and the list draw `policy-change-review`. [PROCESS-20](2026-12-26-what-the-coordinator-may-do-for-the-maintainer.md) says who reads the list's.

Why: 4 vCPU took 11.7 minutes a job against 3.9 on 16.

Decided: macOS layout maintainer 2026-11-20 (cs), [issue #599](https://github.com/melian-agent/melian/issues/599); Node 26 alone maintainer 2026-12-06 (cs), "latest node lts only"; 16 vCPU and the tag-removal limit coordinator

Serves: none; it says how the team works.
