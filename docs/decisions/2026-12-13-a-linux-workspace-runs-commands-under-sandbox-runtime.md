# A Linux workspace runs commands under sandbox-runtime

Status: proposed for [issue #779](https://github.com/melian-agent/melian/issues/779), not built. The attacking review below ran before any adapter code, as the issue asks. It adds a Linux adapter to [the workspace decision](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md) and changes none of its rules; the pull request that builds it declares the amendment.

Choice: on Linux, the workspace port's second adapter runs each command under `@anthropic-ai/sandbox-runtime`, which starts bubblewrap, wrapped in `unshare --user --map-current-user --ipc` as a probe is. Melian builds the policy it passes, and refuses a policy that sandbox-runtime would honour but that breaks a rule below.

Why: the `melian round` workflow runs on GitHub's Linux runners, where Apple's `container` tool does not exist. The maintainer ruled that a round runs the reviewer under this boundary as soon as it exists. The threat is the reviewer's own commands: a model writes them after reading the diff, so text planted in a change can steer them, and whatever they read can leave through their output.

## The maintainer's rulings

Quoted from [issue #779](https://github.com/melian-agent/melian/issues/779), which relays rulings given on 2026-12-12 in the coordinator's session and recorded on [issue #652](https://github.com/melian-agent/melian/issues/652):

- Reads: "yes, but which directories to allow should be configured by the repo". On the finding that every system path opens more than system paths: "keep as ruled".
- The Actions round: "don't wait for C allow action rounds to run with the reviewer as soon as we have b".
- The reuse key: "ignore host programs, beyond the allowlisted dirs, rather than node specific".

Everything else below is a builder agent's choice, labelled as one, and stands until the coordinator or the maintainer answers.

## What a command can read

The root is read-only. The issue reads the ruling as: every system path is readable, the home directory is denied, and the repository's base policy names directories under it that are opened back.

Builder agent's choices, from the cases below:

- Melian denies by literal path, never by a relative glob. sandbox-runtime 0.0.81 ignores a relative deny glob such as `**/.env*` on Linux, and expands an absolute one by walking the disk at each wrap: `/tmp/**/.env*` took 43 seconds here. So a pattern over the whole disk cannot enforce "any `.env`" or "any `.git`".
- Denied as regions, beside the home directory: `/home`, `/root`, `/tmp`, `/var/tmp` and `/run/user`. These are where the reviewer's and other users' checkouts, temporary files and sockets live on a runner and a workstation. The scratch and the copy sit under `/tmp` and are bound back writable. This narrows the ruled read set; the coordinator is asked whether that stands.
- Denied by literal path, wherever they are: the checkout and its git common directory, Melian's state directory, every directory the never-list names that `XDG_CONFIG_HOME`, `XDG_DATA_HOME` or `XDG_STATE_HOME` places outside the home directory, Node's `etc/npmrc` and npm's builtin `npmrc` beside the Node that runs Melian, and `/etc/npmrc`.

## The list no policy can open

The issue lists `.ssh`, `.aws`, `.gnupg`, gh's and Melian's configuration and store, any `.git` outside the workspace, `.codex`, `.claude`, `.pi`, any `.env`, every npm configuration file including Node's `etc/npmrc` and npm's builtin one, shell history and keychains.

The cases confirm what the issue expected: a more specific allow wins in sandbox-runtime, and a hard link in an opened directory serves a listed file. So Melian enforces the list itself, when it builds the policy, before any command runs. Builder agent's choices for how:

1. Each directory the repository opens is resolved, links followed, and refused when it is at or under a listed path, or when a listed path is under it. A listed path is matched by name in any letter case.
2. Each opened directory is walked once, without following links. It is refused when it holds an entry with a listed name, a symbolic link, or a regular file whose device and inode match a listed file's. The listed files come from the same resolution as rule 1, so the inode set is bounded: the home directory's listed entries, the state directory, and the named npm files. The walk is bounded at 100,000 entries and refuses past it.
3. A refusal names the path and the rule, and opens no workspace. `melian doctor` shows it.

What this cannot catch, and the decision says so: a listed name made inside an opened directory after the walk. The opened directory is a live bind of the host's, and the case "a path created after the run starts" showed a `.env` made there at 0.5 seconds read at 2 seconds. A command cannot make it, since an opened directory is read-only to the command. Another process of the reviewer's can. A `.git` or `.env` in a system path outside the denied regions, such as `/opt/project/.git`, stays readable, as the ruling accepted for checkouts outside the home directory; Melian finds only those it can name.

## What a command can write

The copy and the workspace's scratch, nothing else. Builder agent's choice: sandbox-runtime also binds `/tmp/claude` writable for every command it wraps when that directory exists, and points `TMPDIR` there. That directory is shared by every sandbox of the machine, so one run could leave a file for the next. Melian passes it as a deny-write path and sets `TMPDIR` to the scratch.

## What a command can reach

No host. sandbox-runtime unshares the network namespace, and routes a proxy through it that allows no domain. Builder agent's choice: Melian passes `allowedDomains: []`, never leaves the network unconfigured, since sandbox-runtime unshares nothing then. A command cannot open a connection to the reviewer's own listener on `127.0.0.1` nor to the internet.

Prepare is open. The workspace decision asks that prepare reach the internet and nothing else. sandbox-runtime's proxy filters by domain, so a list of registries would reach those alone. The recipe names no domains today. Builder agent's choice until a ruling: a recipe with prepare commands opens no Linux workspace, as on macOS.

## The environment

Melian starts the sandbox with `PATH`, `HOME` set to the scratch, `LANG`, and nothing else of the reviewer's. sandbox-runtime adds its own: the proxy variables, `SANDBOX_RUNTIME`, `TMPDIR`, `GIT_CONFIG_PARAMETERS`, `GIT_SSH_COMMAND` and `JAVA_TOOL_OPTIONS`. It composes `JAVA_TOOL_OPTIONS` from Melian's own process's value, whatever the child's environment says, so a value the reviewer set reached the command in the case below. Melian denies that variable through sandbox-runtime's credential list, as probes do. The proxy password it sets opens only that proxy, which allows no host.

## Other processes

A command must not read another process's environment or arguments. On Linux this rests on the run's own process namespace: sandbox-runtime passes `--unshare-pid` and mounts a fresh `/proc` unless `enableWeakerNestedSandbox` is set. Builder agent's choices: Melian never sets it, and the adapter is unavailable where `--proc` cannot mount, which `melian doctor` reports. `scripts/round-probe-containment.mjs` gains the workspace profile and proves, on the runner, that a command reads no canary in any `/proc/<pid>/environ` or `cmdline` before a step holds a login.

## Detached processes

A run ends when its root process exits. With its own process namespace, bubblewrap's init is that namespace's pid 1, and the kernel kills every process in it when pid 1 exits. In the case below a double fork and a background job holding the output pipe both died with the root, and the run returned in under a second. Melian still never waits on the output pipe, and treats a survivor as possible: it ends the run at the root's exit and closes the pipe.

## The reuse key

The adapter's `kind` names sandbox-runtime and its installed release, read from its own `package.json`, and the repository's opened directories as the base policy writes them. Builder agent's choice: the key holds the opened directories as written, sorted, and nothing inside them, by the ruling; no case for Node or git. A recipe's image means nothing on Linux, so the key keeps it as written and the adapter ignores it. The pull request carries the identity guideline's row.

## The copy

`WorkspaceTree.clone` copies with `COPYFILE_FICLONE`, a reflink where the filesystem has one and a plain copy where it does not. Both this container and a GitHub runner use ext4, so the case ran a plain copy: a command's write changed the copy and left the basis whole. No overlay mount is used.

## The attacking review

Run on 2026-12-13 in a Claude Code cloud container, with bubblewrap, socat and ripgrep installed and user namespaces on, against sandbox-runtime 0.0.81, as `packages/pipeline/test/linux-workspace-sandbox.test.ts`. Each case builds a fake home and fake secrets holding a random canary, and calls the real sandbox.

Held:

- Every listed file under the home directory, directly, by a symbolic link from the copy, and by `..` from the opened directory and from the copy.
- A `.git` and a `.env` outside the home directory, and a stand-in for Node's `etc/npmrc`, each denied by literal path, directly, by link and by `..`.
- A file made in a denied region after the run started.
- `/tmp` denied as a region: a neighbour of the scratch read as denied, while the copy under it stayed readable and writable.
- Writes outside the copy and the scratch: the run's parent, the opened directory and the checkout.
- Another process of the same user, holding a canary in its environment and its arguments: no `/proc` entry showed either.
- A double fork and a background job holding the output pipe: both ended with the root.
- The reviewer's own listener on `127.0.0.1`, and the internet: neither reached.
- The copy: a write left the basis whole.

Did not hold under sandbox-runtime alone, so Melian refuses or denies it itself:

- A more specific allow under a denied listed path read the listed file.
- A hard link in an opened directory read a listed file.
- A relative deny glob denied nothing; an absolute one missed a file made after the wrap.
- `/tmp/claude` was writable and shared.
- `JAVA_TOOL_OPTIONS` carried the reviewer's value.

Not shown here, and what would show them:

- A host with no process namespace. Here even `enableWeakerNestedSandbox` showed no other process, since this container runs in a process namespace of its own. A GitHub container job without privileges, where bubblewrap cannot mount `/proc`, would show whether the adapter refuses there.
- The job's own other processes on a runner. The case used a process the test started; the runner check in `scripts/round-probe-containment.mjs` reads every pid on the runner.
- A reflink or overlay copy. Neither this container nor a hosted runner has btrfs or XFS.
- Keychains. Linux keyrings are kernel objects, not files; a command in a fresh user namespace should not reach the session keyring, and no case tried.
