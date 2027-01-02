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
- `packages/pipeline/src/tool-cache.ts` and `scripts/check-release-age.mjs` decide how new a tool may be. [The inventory](2027-01-02-issue-952-test-needs-mutants.json) holds 13 claimed mutants of them, each killed by one named test at ba0ddfd48.
