# A probe's git starts by its own path

Amends: [Probes run git and import workspace packages](2026-11-22-probes-run-git-and-workspace-imports.md), the link named `git` in the probe's scratch, now a script that starts git by its own path

Status: chosen by the builder for [issue #726](https://github.com/melian-agent/melian/issues/726). The coordinator chose a script over the other options on 2026-12-06 and set its conditions; that is a choice of approach, not a maintainer ruling. Nothing here widens what a probe may read, write or run.

## Problem

On macOS a probe's git could run `git init` but not fetch, clone or push to a local repository. The probe's scratch held a link named `git` to the developer tools' git, and that link was on the probe's `PATH`. Apple's git finds its exec path and templates from the path it was started by, not the path a link leads to. Started as `<scratch>/git/git`, it looked for its templates and its exec path under `<scratch>` and found neither. `git init` only warned that its templates were missing. A clone needs `git-upload-pack`, and with no exec path git found it on `PATH` as Apple's shim in `/usr/bin`. The shim runs `xcode-select`, which cannot read `/var/select/developer_dir` in the sandbox, so the clone failed with "Could not read from remote repository". CI's `test (macos, 26)` showed both at db4b680eb, as the coordinator read from its log on 2026-12-06.

Setting `GIT_EXEC_PATH` and `GIT_TEMPLATE_DIR` in the probe's environment fixes git for any caller that keeps them, but core's `withoutGitVariables` strips every `GIT_` variable but `GIT_CONFIG_NOSYSTEM`. `melian store prune`, the tool cache and the test that builds a repository inside a probe all go through it, so the git they start would still fail.

## Choice

The scratch's `git` directory holds one script named `git`, mode 0755:

```sh
#!/bin/sh
exec '<program>' "$@"
```

`<program>` is the path `probeGit` returned, quoted by the probe's `quote`: single quotes, each quote inside written `'\''`. No character in the path can end the quote or add a word; a test starts a fake git at a path holding a space, a single quote, `$HOME`, backquotes and double quotes, and checks it received each argument whole.

The rule that only git is reachable by name stands. The directory holds one entry, the script, and it starts the one program the sandbox already lets a probe read. Its neighbours in the developer tools' `usr/bin` remain neither granted nor on `PATH`. `/bin/sh` is among the system's programs a probe already runs.

A head cannot steer the program's path. The host names it before the sandbox starts, through `xcrun --find git`, run with `PATH=/usr/bin:/bin`, `HOME=/var/empty` and no other variable, and `probeGit` checks it lies inside the developer directory. A probe cannot change the script: it may write only `<scratch>/run`, and the script sits in `<scratch>/git`, which it may read and not write. The directory's mode stays as `mkdir` made it, since a mode-0555 directory stopped `close()` removing the scratch in [pull request #690](https://github.com/melian-agent/melian/pull/690); the sandbox, not the mode, keeps the probe out.

Linux is unchanged: git lives among the system's programs and the scratch holds no `git` directory.

The probing environment's key keeps its `linked` and `linked-no-system` labels. They record whether git and its system configuration were found, which the script leaves as they were. The change reaches the key through the probe's code hash.

Inside the sandbox git and its upload-pack still warn that they cannot read `/etc/gitattributes`, and carry on. The sandbox denying that read is right, and the probe gains no grant to quiet it. The test checks each step's exit code and that its standard error names no `fatal:`, `error:`, `xcode-select` or missing templates; at ab1b59612 the warning was all either git wrote.
