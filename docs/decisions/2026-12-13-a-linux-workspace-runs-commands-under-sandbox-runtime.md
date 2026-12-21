# A Linux workspace runs commands under sandbox-runtime

Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), its adapters, the recipe's opened directories, and its process limit, environment and image on Linux

Status: decided for [issue #779](https://github.com/melian-agent/melian/issues/779), which [pull request #802](https://github.com/melian-agent/melian/pull/802) builds. This decision lands on `main` first, so that pull request's rounds review against it. The attacking review at the end ran before any adapter code, as the issue asks. This decision adds a Linux adapter to [the workspace decision](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md). On Linux it amends three of that decision's rules, by the maintainer's rulings below: a process limit binds, the environment holds nothing of the host's, and a command runs in the recipe's image. Until pull request #802 lands, `main` holds none of the code, configuration or tests this decision names, such as `workspace.read` and `packages/pipeline/src/sandbox-workspace.ts`.

Choice: on Linux, the workspace port's second adapter, `SandboxAdapter`, runs each command under `@anthropic-ai/sandbox-runtime`, which starts bubblewrap, wrapped in `unshare --user --map-current-user --ipc` as a probe is. Melian builds the policy it passes, and refuses a policy that sandbox-runtime would honour but that breaks a rule below. `melian doctor` opens a workspace with it on Linux and with Apple's `container` tool elsewhere.

Why: the `melian round` workflow runs on GitHub's Linux runners, where Apple's `container` tool does not exist. The maintainer ruled that a round runs the reviewer under this boundary as soon as it exists. The threat is the reviewer's own commands: a model writes them after reading the diff, so text planted in a change can steer them, and whatever they read can leave through their output.

## The maintainer's rulings

Quoted from [issue #779](https://github.com/melian-agent/melian/issues/779), which relays rulings given on 2026-12-12 in the coordinator's session and recorded on [issue #652](https://github.com/melian-agent/melian/issues/652):

- Reads: "yes, but which directories to allow should be configured by the repo". On the finding that every system path opens more than system paths: "keep as ruled".
- The Actions round: "don't wait for C allow action rounds to run with the reviewer as soon as we have b".
- The reuse key: "ignore host programs, beyond the allowlisted dirs, rather than node specific".

Two more, given on 2026-12-13 in the coordinator's session and [recorded on the issue](https://github.com/melian-agent/melian/issues/779#issuecomment-7666819303):

- Asked whether `/home`, `/root`, `/tmp`, `/var/tmp` and `/run/user` may be denied as whole regions: "that may prevent some repos from being able to run". The coordinator reads that as no.
- Asked what prepare may reach: "named hosts or defined policy that allows more, repos choice". [Issue #800](https://github.com/melian-agent/melian/issues/800) builds it.

Five more, given on 2026-12-15 in the coordinator's session, where the maintainer answered the coordinator's recommendations "all as recommended", and [recorded on pull request #802](https://github.com/melian-agent/melian/pull/802#issuecomment-7722633465):

- A command can read the host's kernel session keyring: a known limit for now, with a follow-up that must land before the shell reviewer runs by default on a Linux host.
- A command can read the host outside the home directory: the design stays as ruled, with a follow-up for reading other Melian workspaces under `/tmp`.
- No process or memory limit on Linux: the workspace decision is amended to name it a Linux known limit, with a follow-up.
- Scratch space, `HOME` and `TMPDIR`, is not counted against the size limit: a follow-up.
- A recipe's `image` is ignored on Linux: kept, with a follow-up that has `melian doctor` warn when an image is set and ignored.

Three more, given on 2026-12-15 in the coordinator's session and [recorded on pull request #802](https://github.com/melian-agent/melian/pull/802#issuecomment-7723980576):

- Asked which programs a command finds: "path 3 for now separate discussion on workspace in sandbox". A command keeps the host's `PATH` for now, as a known limit, and no other option is ruled. [Issue #820](https://github.com/melian-agent/melian/issues/820) waits for that discussion.
- Asked what happens when Melian runs as root: "root 1". The Linux adapter is unavailable as root, and `melian doctor` says why. [Issue #821](https://github.com/melian-agent/melian/issues/821) keeps the other option, running each command as an unprivileged user, open and unruled.
- The adapter's file joins the signal-sending files that automatic mutation skips: "802 signal read".

Asked whether the follow-ups for other workspaces and for process and memory limits should also gate the shell reviewer running by default on a Linux host, as the keyring's does, he answered "as I ruled" on 2026-12-15, in the coordinator's session, as [recorded on pull request #811](https://github.com/melian-agent/melian/pull/811#issuecomment-7724014962). Neither gates it.

The coordinator approved the walk, the reuse key and the fixes for the review's findings on 2026-12-13, as approaches, not rulings. Everything else below is a builder agent's choice.

## What a command can read

The root is read-only. Every system path is readable, the home directory is denied, and the repository's base policy opens directories back with `workspace.read`: up to 32 absolute paths or paths starting `~/`, the home directory's. The sandbox denies every home any of Melian's own readers would read: the one `$HOME` and Node's `os.homedir()` name, which `~/` means, and the one the password database names, which ssh reads, with the list under each. `deniedRegions` in `packages/pipeline/src/sandbox-workspace.ts` holds the one denied region, so widening it is a line.

A command also reads sandbox-runtime's `vendor/seccomp` directory, where the sandbox runs its seccomp helper from inside the namespace. When Melian is installed under the home directory, the home denial hid the helper and every command failed to start. The directory holds the package's two prebuilt `apply-seccomp` binaries and their build script, which anyone can download from npm, so the allow exposes nothing of the host's.

A path can name two places. Where a link comes before a `..` segment, or the path is a link, the kernel opens one place and a reader that folds the segment as text, as Melian's own readers and npm do, opens another. One function in the adapter, `spellings`, gives both, and every path Melian denies or compares goes through it: each home, each variable's path, each listed path, and what the sandbox would make writable under the home. The maintainer ruled on 2026-12-19, "802 resolve each", and three instances found one at a time made the class one place.

Melian denies by literal path, never by a relative glob. sandbox-runtime 0.0.81 ignores a relative deny glob such as `**/.env*` on Linux, and expands an absolute one by walking the disk at each wrap: `/tmp/**/.env*` took 43 seconds here.

Beside the home directory, Melian denies each listed path by name: the checkout and its git common directory, which `melian doctor` passes; every path the list below names under the home directory; each place the host's variables move a listed one to; Node's `etc/npmrc` and npm's builtin `npmrc` beside the Node that runs Melian; and `/etc/npmrc` and `/usr/local/etc/npmrc`. It also asks npm's own configuration loader, `@npmcli/config`, which files npm reads its built-in, global and user configuration from on the host, and denies each. Each of those files can move the next, so a `globalconfig` a user `.npmrc` sets, or a prefix `PREFIX` or `DESTDIR` moves, is denied as npm would read it. The loader reads from an empty project Melian makes, never the checkout, by the maintainer's answer of 2026-12-20, "802 drop checkout npmrc": a checkout's `.npmrc` is the head's, and reading it on the host let a head make the loader expand Melian's environment into a denied path, or read a FIFO or a `/proc` file without end. Known limits names what that leaves.

A loader that throws opens no workspace, and the refusal is a fixed sentence with none of the loader's text, since its message can quote a path it expanded from the host's own configuration. The coordinator chose this on 2026-12-20, for a round finding on pull request #802.

The variables, and why each is there:

- `GH_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR` and `CLAUDE_CONFIG_DIR` move gh's, Codex's, Pi's and Claude Code's logins.
- `MELIAN_STATE_DIR` moves Melian's store, which holds reviews and the marker secret.
- `NPM_CONFIG_USERCONFIG` and `NPM_CONFIG_GLOBALCONFIG`, in any letter case, as npm reads them, move npm's configuration, which can hold a registry token.
- `NPM_CONFIG_PREFIX`, in any letter case, moves npm's global configuration to its `etc/npmrc`.
- `XDG_CONFIG_HOME` moves gh's and Melian's configuration to its `gh` and `melian`.
- `XDG_DATA_HOME` moves the desktop keyring to its `keyrings`, and fish's history to its `fish`.
- `XDG_RUNTIME_DIR` moves the container tools' default login to its `containers/auth.json`.
- `GNUPGHOME` moves GnuPG's keys.
- `AWS_SHARED_CREDENTIALS_FILE` and `AWS_CONFIG_FILE` move AWS's credentials and profiles.
- `HISTFILE` moves a shell's history.
- `DOCKER_CONFIG`, `KUBECONFIG`, `CLOUDSDK_CONFIG`, `AZURE_CONFIG_DIR`, `HELM_CONFIG_HOME`, `GLAB_CONFIG_DIR` and `REGISTRY_AUTH_FILE` move Docker's, Kubernetes', Google Cloud's, Azure's, Helm's, GitLab's and the container tools' logins. `KUBECONFIG` holds a list split on `:`, and Melian denies each.
- `CARGO_HOME`, `GRADLE_USER_HOME`, `COMPOSER_HOME`, `BUNDLE_USER_CONFIG`, `PIP_CONFIG_FILE` and `TF_CLI_CONFIG_FILE` move Cargo's, Gradle's, Composer's, Bundler's, pip's and Terraform's registry tokens.
- `NETRC`, `PGPASSFILE`, `MYSQL_HOME` and `GIT_CONFIG_GLOBAL` move the netrc logins, PostgreSQL's and MySQL's passwords, and git's global configuration, which can name a credential helper's store.
- `PASSWORD_STORE_DIR` moves `pass`'s store. `POETRY_CONFIG_DIR`, `BUNDLE_USER_HOME`, `GOENV` and `HUB_CONFIG` move Poetry's `auth.toml`, Bundler's `config`, Go's `env` file and hub's login.
- `NODE_REPL_HISTORY` and `PYTHON_HISTORY` move Node's and Python's interactive history.
- `GOOGLE_APPLICATION_CREDENTIALS`, `AWS_WEB_IDENTITY_TOKEN_FILE` and `AZURE_FEDERATED_TOKEN_FILE` name a Google Cloud service account's key and the token files AWS and Azure workload identity read.

An empty variable counts as unset. A relative `MELIAN_STATE_DIR` is under the checkout, as the CLI resolves it. Any other value starting `~/` is under the home directory, as a shell would expand it. Any other relative value refuses the workspace, since Melian cannot say what it names, and the refusal names the variable and its value.

## The list no policy can open

The issue lists `.ssh`, `.aws`, `.gnupg`, gh's and Melian's configuration and store, any `.git` outside the workspace, `.codex`, `.claude`, `.pi`, any `.env`, every npm configuration file, shell history and keychains.

The maintainer widened it on 2026-12-19: no workspace policy can open a file that holds a secret, for any toolchain. He answered "all toolchains, all secrets" in the coordinator's session, and "802 list read" to [the list proposed on pull request #802](https://github.com/melian-agent/melian/pull/802#issuecomment-7870217638), as [recorded there](https://github.com/melian-agent/melian/pull/802#issuecomment-7872287607): `~/.gitconfig` stays out, since it holds no secret of its own, and `~/.claude.json` is in. Under the home directory the list adds the logins of Docker, Kubernetes, Helm, Google Cloud, Azure, DigitalOcean, GitLab and hub; the registry tokens of Cargo, Maven, Gradle, pip, Poetry, RubyGems, Bundler, Composer, NuGet, Yarn, Go and Terraform; git's stored credentials, `.pgpass`, `.my.cnf`, `.vault-token` and `pass`'s store. Terraform's `.terraformrc`, s3cmd's `.s3cfg` and boto's `.boto` came after, within that ruling, as the coordinator asked on 2026-12-20, in its session. `listedUnderHome` in the adapter holds them all. A list of names cannot be complete: a toolchain Melian does not know keeps its secret where the list does not look, and the home directory's denial is what covers it until a policy opens that place.

Two entries came after his read, within that ruling, as the coordinator read it on 2026-12-20: fish's history at its default place, `~/.local/share/fish`, and the container tools' login in the runtime directory, `$XDG_RUNTIME_DIR/containers/auth.json`, and `/run/user/<uid>/containers/auth.json`, where podman writes it when the variable is unset.

A more specific allow wins in sandbox-runtime, and a hard link in an opened directory serves a listed file, so Melian enforces the list itself, every time a workspace opens, before any command runs:

1. Each opened directory is resolved, links followed. It is refused when it does not exist, when it is at or under a listed path, when a listed path that exists is under it, compared in any letter case, or when a component of its resolved path is a name rule 2 lists. A listed path that does not exist does not refuse the directory that would hold it, so a user can open the Node install a version manager keeps, whose `etc/npmrc` is usually absent; sandbox-runtime denies that path to each command that starts after it is made.
2. Each opened directory is walked, following no link. It is refused when it holds an entry, at any depth, whose name, in any letter case, is the last name of a path listed under the home directory, or `.git`, `npmrc` or `melian.secrets.yaml`, or starts `.env`, or is `.history`, or ends `_history`. The adapter computes these names from `listedUnderHome`, so the two lists cannot drift apart. It skips a short written list of generic last names, `genericNames`, each with its reason: `gh`, `melian`, `fish`, `gcloud`, `doctl`, `credentials`, `settings.xml`, `gradle.properties`, `pip.conf`, `auth.toml`, `config`, `auth.json`, `NuGet.Config`, `.yarnrc`, `.yarnrc.yml`, `env`, `hub` and `helm`. Projects and packages commit files and directories by those names for their own use. So the walk does not refuse an opened directory for holding one: a Composer `auth.json`, a Maven `settings.xml`, a pip `pip.conf`, a Gradle `gradle.properties`, a Bundler `config`, a `NuGet.Config` or a Yarn `.yarnrc` inside an opened directory stays readable, even when it holds a token. Each stays unreadable at its listed place under the home directory, or where a listed variable moves it, since those paths are denied by path and refuse any opened directory at or above them. This is a gap in the maintainer's rule that no policy can open a secret, which a test of contents could close and a list of names cannot; the coordinator took it to him for a read on 2026-12-20. A test fails when a listed path's last name is neither refused nor on that list.
3. When the walk found a regular file with a second link, Melian walks the listed paths that exist, following no link, and refuses the opened directory when such a file shares its device and inode with a file there. A file with one link cannot be a hard link to anything, so an opened directory without one costs no second walk.
4. Each walk reads at most 100,000 entries, and refuses past it. A listed directory Melian cannot list refuses too, when the second walk is needed, and so does a name holding U+FFFD, which is how Node decodes a name it cannot read as UTF-8, and a directory spelt that way could be walked in its place. Both walks fail closed.
5. A refusal names the path and the rule, opens no workspace, and shows in `melian doctor`.

The walk does not refuse a symbolic link, a builder agent's choice the coordinator confirmed on 2026-12-13. `~/.nvm` holds `bin/npm -> ../lib/node_modules/npm/bin/npm-cli.js` and its like, so a refusal would close the directory the ruling meant to open. bubblewrap enforces a read by mount, not by name, so a link to a listed path reads as denied. Nor does it refuse every file with a second link: a pnpm store, and any `node_modules` pnpm built, are hard links throughout.

## Known limits

Two of these, a `.git` or `.env` outside the listed paths and a listed name made after the walk, are done-criteria of the issue that cannot be met as written. The maintainer's ruling of 2026-12-15 keeps the host readable outside the home directory.

- A `.git` or `.env` outside the workspace, the home directory and the listed paths, such as `/opt/project/.git`, stays readable. sandbox-runtime cannot deny by pattern on Linux, and the maintainer declined to deny `/tmp`, `/home` and their like as regions, so Melian denies only the paths it can name.
- A command can read another workspace's copy and scratch. Each workspace keeps them in the host's temporary directory, under `melian-workspace-` and `melian-sandbox-`, which the read-only root shows, so a command reads the head, and the writes, of any other workspace open at the same time. A follow-up keeps one workspace's directories from another's commands. By the maintainer's ruling of 2026-12-15, this follow-up does not gate the shell reviewer running by default on a Linux host; only the keyring's does.
- A command can read the host's kernel session keyring, which it inherits from the process that runs Melian. Keyrings are kernel objects, not files, so no denial by path reaches them. By the maintainer's ruling, its follow-up lands before the shell reviewer runs by default on a Linux host.
- A command runs with no limit on its processes or memory but the host's own, and none on its CPU. The namespaces hide what a command sees, not what it uses, so a fork bomb or a large allocation can exhaust the host before the wall clock ends the command. The macOS machine holds 512 processes, 4 GiB and 4 CPUs, and the workspace decision's rule that a process limit binds does not hold on Linux. A follow-up adds the limits. By the maintainer's ruling of 2026-12-15, this follow-up does not gate the shell reviewer running by default on a Linux host; only the keyring's does.
- The scratch that holds `HOME` and `TMPDIR` sits on the host's disk outside the copy, so what a command writes there does not count against its size limit. The free-space floor still ends it where the scratch shares the copy's disk. On macOS `/tmp` is in the machine's memory. A follow-up counts the scratch.
- A recipe's `image` changes nothing on Linux: a command runs the host's programs, not the image's. A follow-up has `melian doctor` warn when an image is set and ignored.
- A hard link to a secret outside the listed paths is read, since Melian can match only files it can name.
- A listed credential that is a symbolic link leaves its target readable. Melian denies the link's path, not where it leads, and the host stays readable outside the home directory, so where `~/.ssh/id_ed25519` links to `/run/secrets/deploy-key`, a command reads the key at `/run/secrets/deploy-key`. The hard-link check follows no link inside a listed directory either: where `~/.ssh/id_ed25519` links to `~/vault/key`, and an opened directory holds a hard link to `~/vault/key`, a command reads the key through that hard link. The maintainer named both a known limit on 2026-12-20, "802 link limit named". [Issue #856](https://github.com/melian-agent/melian/issues/856) resolves each link under the listed paths, in a bounded walk, denies its target and compares it in the hard-link check.
- Melian refuses to open a pnpm store whose files are hard-linked into the checkout's `node_modules`. The checkout is a listed path, and the check compares each linked file in an opened directory against every file in the listed paths. The walk above meant to allow a pnpm store; a follow-up leaves the checkout's own `node_modules` out of that comparison.
- The walk runs once, when the workspace opens, and its result stands for every later command, so the last limit below holds for each of them.
- A command can write into a FIFO that the read-only root shows, such as one a host service reads at `/opt/host-control`. A read-only mount stops a command changing a file, not writing through a FIFO. A follow-up denies or masks the special files a command can reach.
- A command takes Melian's own `PATH` and `LANG`, so a host `PATH` that puts another directory first picks which `git` a command runs. [The workspace decision](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md) says a command's environment holds nothing of the host's; this adapter departs from it for those two. The maintainer's ruling keeps the host's `PATH` until a separate discussion of the workspace in the sandbox, for which [issue #820](https://github.com/melian-agent/melian/issues/820) waits; no option is ruled.
- A listed path that another process of the host makes while a command runs is read by that command, and denied to the next. sandbox-runtime fixes its denials when a command starts, and the real-sandbox test makes a listed file under an opened directory mid-command and reads it. The same holds for a listed path outside the home directory, such as `/etc/npmrc`, made while a command runs. A command cannot make either, since it writes only its copy and scratch.
- A listed name, or a hard link, that another process of the host makes in an opened directory after the walk is read. An opened directory is a live bind of the host's; the attacking review saw a `.env` made there at 0.5 seconds read at 2 seconds. A command cannot make one, since an opened directory is read-only to it.
- A checkout's `.npmrc` can point npm run in the copy at a user or global configuration file outside the home directory, which a command then reads, since the host stays readable outside the home directory by the maintainer's ruling of 2026-12-15. Melian does not read the checkout's `.npmrc` on the host, and inside the sandbox a `${NAME}` there expands from the command's environment, which holds no login. The host's own configuration, its `.npmrc` and `npm_config_*` variables, can still point the loader at a FIFO or a `/proc` file, as [issue #831](https://github.com/melian-agent/melian/issues/831) records; that is the host owner's file.
- Which files npm reads comes from the loader's rules as Melian pins it, not from the host npm's version, and the loader looks for npm's built-in configuration beside the Node that runs Melian. A host npm whose rules differ, or one installed elsewhere, can read a file Melian did not deny.
- Melian compares names in lower case, which is not the case folding a filesystem does. On ext4 with casefold, vfat, NTFS or exFAT, a name the filesystem takes for a listed one and lowercasing does not opens that listed path. ext4's casefold normalises Unicode first, for one, so where `GNUPGHOME` names a directory with an `é`, the same name with `é` spelt as `e` and a combining accent opens it. A follow-up compares by the filesystem's own answer, the device and inode, or refuses an opened directory on a case-insensitive filesystem.

## What a command can write

The copy and the workspace's scratch, nothing else. sandbox-runtime binds `/tmp/claude` writable for every command it wraps, and every sandbox of the machine shares it, so one run could leave a file for the next. Melian passes it as a deny-write path, and sets `HOME` and `TMPDIR` to directories in the scratch. sandbox-runtime also binds `~/.npm/_logs` and `~/.claude/debug` writable once a policy reads them, so `workspace.read: ["~/.npm/_logs"]` would let a command write there. Melian denies writes to each that exists. One that does not exist stays unwritable, since its parent is read-only, and a denial would make a mount point for it in the home directory.

## What a command can reach

No host. sandbox-runtime unshares the network namespace and routes a proxy through it that allows no domain. Melian passes `allowedDomains: []`, never an unconfigured network, since sandbox-runtime unshares nothing then.

A recipe with prepare commands opens no Linux workspace, as on macOS, until [issue #800](https://github.com/melian-agent/melian/issues/800) lets a repository name the hosts prepare may reach. A command that asks for the network is refused with the same reason.

## The environment

Melian starts the sandbox with `PATH` and `LANG` alone of its own environment, and the command with `HOME` and `TMPDIR` in its scratch. sandbox-runtime adds its proxy variables, `SANDBOX_RUNTIME`, `GIT_CONFIG_PARAMETERS`, `GIT_SSH_COMMAND` and `JAVA_TOOL_OPTIONS`. It composes `JAVA_TOOL_OPTIONS` from Melian's own process's value, whatever the child's environment says, so Melian denies that variable through sandbox-runtime's credential list, as probes do.

## Other processes

A command must not read another process's environment or arguments. On Linux this rests on the run's own process namespace: sandbox-runtime passes `--unshare-pid` and mounts a fresh `/proc` unless `enableWeakerNestedSandbox` is set. Melian never sets it, and the adapter is unavailable where sandbox-runtime says it cannot run. `packages/pipeline/test/sandbox-workspace-real.test.ts` runs in CI, where `MELIAN_PROBE_SANDBOX=1` makes it required: it puts a canary in Melian's own environment and shows no `/proc/<pid>/environ` or `cmdline` a command can read holds it. `scripts/round-probe-containment.mjs` gains a workspace profile with [issue #780](https://github.com/melian-agent/melian/issues/780), the first round to run a workspace; until then no round step holds a login beside one.

## Running as root

The adapter is unavailable when Melian runs as root, and `melian doctor` says why, by the maintainer's ruling. As root, each command would run as root mapped into the sandbox's user namespace, and read any file root may outside the denials, such as `/etc/shadow`.

## Starting and ending

The command's prefix writes a byte to a pipe on descriptor 3 once the sandbox has started, then closes it, so the command never holds it. A sandbox that exits without that byte never started: Melian reports it unavailable, with up to 64 KiB of the sandbox's own text, and hands on no output. Output that arrives before the byte waits for it.

A run ends when its root process exits. bubblewrap's init is the namespace's pid 1, and the kernel kills every process in the namespace when it exits. Ending a command kills the sandbox Melian started, by its own process object, up to three times two seconds apart, then closes the sandbox's session and removes the scratch. A sandbox that outlives three kills is an error, and its scratch is kept.

## The reuse key

The adapter's `kind` names sandbox-runtime and its installed release, read from its own `package.json`, and the opened directories as the base policy writes them, sorted, and nothing inside them, by the ruling. A recipe's image means nothing on Linux, so the key keeps it as written and the adapter ignores it. The identity guideline's row says so.

## The copy

`WorkspaceTree.clone` copies with `COPYFILE_FICLONE`, a reflink where the filesystem has one and a plain copy where it does not. Both this container and a GitHub runner use ext4, so the case ran a plain copy: a command's write changed the copy and left the basis whole.

## The attacking review

Run on 2026-12-13 in a Claude Code cloud container, with bubblewrap, socat and ripgrep installed and user namespaces on, against sandbox-runtime 0.0.81, as `packages/pipeline/test/linux-workspace-sandbox.test.ts`. Each case builds a fake home and fake secrets holding a random canary, and calls the real sandbox.

Held:

- Every listed file under the home directory, directly, by a symbolic link from the copy, and by `..` from the opened directory and from the copy.
- A `.git` and a `.env` outside the home directory, and a stand-in for Node's `etc/npmrc`, each denied by literal path, directly, by link and by `..`.
- A file made in a denied region after the run started.
- `/tmp` denied as a region, which the adapter does not do: a neighbour of the scratch read as denied, while the copy under it stayed readable and writable.
- Writes outside the copy and the scratch: the run's parent, the opened directory and the checkout.
- Another process of the same user, holding a canary in its environment and its arguments: no `/proc` entry showed either.
- A double fork and a background job holding the output pipe: both ended with the root.
- The reviewer's own listener on `127.0.0.1`, and the internet: neither reached.
- The copy: a write left the basis whole.

Did not hold under sandbox-runtime alone, so Melian refuses or denies it itself, as the sections above say:

- A more specific allow under a denied listed path read the listed file.
- A hard link in an opened directory read a listed file.
- A relative deny glob denied nothing; an absolute one missed a file made after the wrap.
- `/tmp/claude` was writable and shared.
- `JAVA_TOOL_OPTIONS` carried the reviewer's value.

Not shown here, and what would show them:

- A host with no process namespace. Here even `enableWeakerNestedSandbox` showed no other process, since this container runs in a process namespace of its own. A GitHub container job without privileges, where bubblewrap cannot mount `/proc`, would show whether the adapter refuses there.
- The job's own other processes on a runner. The case used a process the test started; the runner check in `scripts/round-probe-containment.mjs` reads every pid on the runner.
- A reflink or overlay copy. Neither this container nor a hosted runner has btrfs or XFS.
- Keychains. Linux keyrings are kernel objects, not files, and no case tried them. A later review found that a command reaches the session keyring, which Known limits lists.
