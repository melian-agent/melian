# Tests say what they need, and a reviewer's sandbox reports none falsely

For [issue #952](https://github.com/melian-agent/melian/issues/952).

Every test file was run in both places a reviewer runs code, as an ordinary user, with no model:

| Where | Failed before | Fail now | Passed before | Pass now |
|---|---|---|---|---|
| A probe | 588 | 0 | 17,246 | 17,536 |
| A workspace | 102 | 0 | 17,950 | 17,999 |

- **Half had one cause.** Melian's source read the repository's `.npmrc`, which both places hide. It reads the committed copy the package already ships, by [the decision](../decisions/2027-01-02-the-release-window-has-a-committed-copy.md).
- **The rest name what they need,** by [the decision](../decisions/2027-01-02-a-test-names-what-it-needs.md). `test-needs.ts` looks for each thing, skips a test that lacks it, and ends the run with 125.
- **The last counts are of two runs.** The whole run left two failures in a probe and six in a workspace: seven that named the wrong need or none, and one in the new test itself. Those files were run again in both places after that, and none failed.
- **Never measure a probe as root.** The first run did, and about 400 more tests failed. Run as root, a probe sees the process numbers of an outer sandbox, so a process cannot find itself in the list.
- **The first check for `.git` was wrong,** and its own test caught it. Git prints nothing when it finds no repository, and an empty path resolves to the working directory, so the check said yes exactly where the answer was no.
- **Three tests were faulty anywhere.** One passed only where a GitHub login was set. Two expected git's words for a folder that is not a mount.
- `packages/pipeline/src/tool-cache.ts` and `scripts/check-release-age.mjs` decide how new a tool may be. [The inventory](2027-01-02-issue-952-test-needs-mutants.json) holds 17 claimed mutants of them, each killed by one named test at 70a0aaa30.

## After the first reviews

Four reviews read 9bec2c382.

- **The report guessed from the filters** which tests a run was asked for. With any tag filter a missing need read as a pass, and a file and line counted tests nobody asked for. `test-needs-runner.ts` now skips once Vitest has applied every filter, and the report counts what it recorded. Vitest sends its list of tests before a runner sees it, and says no more of a group that is skipped whole, so the runner reports those itself.
- **Vitest forgets which files a `related` run named** once it has run, so the setup reads them before.
- **Two missing copies of the release window were equal,** and passed the gate. Now that fails.
- **A failed run said it exits 125.** It says that it failed.
- **The suites for Docker and for Apple's container tool** skipped whole and exited 0. They name `needs-sandbox` too.
- **A change to `test-needs.ts` or its runner** draws a policy notice, since they set the code a run exits with in CI.
- Each need's own check has a case where the thing is there and one where it is not.
