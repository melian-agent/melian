# A probe's git can fetch, clone and push on macOS

[Issue #726](https://github.com/melian-agent/melian/issues/726): on macOS a probe's git ran `git init` but could not fetch, clone or push to a local repository. The probe reached git through a link in its scratch. Apple's git looks for its exec path and templates beside the path it was started by, so it looked under the scratch and found neither.

The scratch now holds a script named `git` that starts the developer tools' git by its own path, quoted so no character in the path can end the quote. [The decision](../decisions-archive/2026-12-06-probe-git-starts-by-its-own-path.md) says why a script and not `GIT_EXEC_PATH`, and why it widens nothing a probe may read, write or run.

Tests:

- `packages/pipeline/test/probe-git-sandbox.test.ts` fetches from, clones and pushes to a repository inside a probe, with the inherited environment and with every `GIT_` variable stripped. It also checks that the probe's git reports the host git's exec path.
- `packages/pipeline/test/probe.test.ts` reads the script and starts a fake git at a path holding a space, a single quote, `$HOME`, backquotes and double quotes, and checks it received every argument whole.

CI's `test (macos, 26)` failed with the tests alone, at db4b680eb: the clone's upload-pack was Apple's `/usr/bin` shim, which could not reach `xcode-select`'s data in the sandbox. At ab1b59612, with the script, every step exited 0, and the one test still failing matched standard error exactly against a warning that the sandbox denies `/etc/gitattributes`. The coordinator read both logs on the host. The test now checks for a failure in standard error instead, and the pull request's report records the runs.

`packages/pipeline/src/probe.ts` guards trust. `melian mutants list origin/main...HEAD --claims-in packages/pipeline/src/probe.ts` lists two generated mutants in it, both run by hand at ab1b59612 and killed by their named tests, which passed unmutated first. [The inventory](2026-12-06-issue-726-mutants.json) records them. `probe-git.ts` changed only in its comments.
