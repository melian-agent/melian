# A Linux workspace runs commands in Docker on gVisor

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), which adapter a Linux workspace opens under
Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), its adapters

Status: decided for [issue #836](https://github.com/melian-agent/melian/issues/836). This decision lands on `main` before any code, so the code's rounds review against it. Until that code lands, `main` holds none of the adapter, option, tests or script this decision names.

Choice: on Linux, a workspace runs each command in a Docker container under gVisor's `runsc` runtime, wherever the Docker daemon answers and lists `runsc`. Everywhere else on Linux it runs under sandbox-runtime, as [pull request #802](https://github.com/melian-agent/melian/pull/802) builds it. A round on Actions names the Docker route, so it never falls back. Under Docker, a command sees the recipe's image, the workspace's copy, a home in the container's memory, and nothing of the runner.

Why: the sandbox-runtime adapter runs a command on the host's own file system and denies pieces of it. Five fix passes on pull request #802 each found another piece to deny, and [issue #830](https://github.com/melian-agent/melian/issues/830) records that the list can never be shown complete. A container turns that around: it shows a command only what Melian mounts. gVisor puts a kernel of its own between the command and the runner's, so an escape needs a gVisor bug and then a kernel bug, not one kernel bug. [The spike of issue #834](https://github.com/melian-agent/melian/issues/834#issuecomment-7752281185) ran this on `blacksmith-4vcpu-ubuntu-2404`, the runner every `melian round` job uses. With only the workspace mounted and no network, a command under Docker on gVisor reached none of the canaries the job planted:

- the runner's home, and another `/tmp` directory;
- the host's environment, and a file a host variable names;
- the host's keyring;
- the network, and the Docker socket.

Memory and tmpfs limits held at the bound and one past it.

## The maintainer's rulings

Given on 2026-12-16 in the coordinator's session, after the spike's report, and [recorded on issue #834](https://github.com/melian-agent/melian/issues/834):

- **"docker route."** A Docker adapter on gVisor becomes the route for a workspace's commands in an Actions round, failing closed when gVisor is absent.
- **"802 fallback."** Pull request #802's sandbox-runtime adapter is finished and merged as the route for a Linux machine without Docker, with its limits as [its decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) records them.

Everything else below is a builder agent's choice, for review before any code.

## Which adapter a Linux workspace opens under

`DockerAdapter.find` looks for the Docker client at a fixed list of paths, `/usr/bin/docker` and `/usr/local/bin/docker`, and never on `PATH`. It then asks the daemon `docker info` and `docker version`. The adapter is available only when all three hold:

1. the client exists;
2. the daemon answers;
3. the daemon's runtimes include `runsc`.

Without a `workspace` option, Melian chooses by what the host has:

- **Docker on gVisor**, where the Docker adapter is available.
- **sandbox-runtime** otherwise, including a host with Docker and no `runsc`. `melian doctor` names the adapter it would open under and why, such as "Docker is at /usr/bin/docker but its daemon lists no runsc runtime".

With `--workspace docker` or `--workspace sandbox`, on `melian review` and `melian doctor`, Melian opens only under that adapter. If the named adapter is unavailable, no workspace opens, the reason says why, and nothing runs under the other. A round on Actions passes `--workspace docker`, so a runner whose `runsc` install failed reviews nothing in a workspace, and never under sandbox-runtime.

`--require-probes` keeps its meaning. Once [issue #780](https://github.com/melian-agent/melian/issues/780)'s reviewer runs commands, a level whose workspace cannot open under `--require-probes` fails, as a level that cannot probe does, and names the adapter's reason.

On macOS, Apple's `container` tool stays the only adapter. `--workspace` there takes only `container`.

## Failing closed without runsc

The adapter passes `--runtime=runsc` on every `docker run`. It never runs a container under `runc` or the daemon's default runtime.

Before each command it reads `docker info`'s runtimes again. A daemon restarted without `runsc` between two commands opens nothing more. After a container starts, Melian does not ask the container which kernel it runs: anything in the image could answer that. The runtime the daemon was told to use is the authority.

## What a command sees

Each command runs in a container of its own, named `melian-ws-<random>`, with these flags:

- `--runtime=runsc`.
- `--pull never`. The image comes from the base's `workspace.image`, which names it by digest alone. A missing image is named with the `docker pull` command that fetches it, as on macOS.
- `--network none`.
- `--user`, set to the reviewer's own uid and gid, so the copy's files stay the reviewer's and `WorkspaceTree` can remove them. When Melian runs as root, it uses 1000:1000 instead.
- `--cap-drop ALL` and `--security-opt no-new-privileges`.
- `--read-only`, with `--tmpfs /tmp`, so the root is the image's and read-only.
- `--mount type=bind,source=<copy>,target=/work`, read and write, as the only mount, with `--workdir /work`.
- `--env HOME=/tmp` and nothing else of Melian's. The command gets the image's own environment, and `PATH` is the image's.

The client itself runs with an empty environment. So `DOCKER_HOST`, `DOCKER_CONFIG` and the rest of the host's variables never choose a daemon, a context or a configuration.

What a command never sees:

- any file of the host but the copy: no home, no other workspace's copy or scratch, no host program, no host FIFO;
- the host's environment;
- the host's keyring;
- the Docker socket;
- any network, the host's included.

`workspace.read`, which pull request #802 adds, means nothing under Docker, since a command runs the image's programs. `melian doctor` says so when it is set and the Docker route is chosen.

## Limits

| Limit | Flag | What it bounds |
|---|---|---|
| Processes | `--pids-limit 1280` | the whole sandbox, gVisor's own threads included |
| Memory | `--memory 4g --memory-swap 4g` | the whole sandbox: the command, gVisor's own memory and the `/tmp` tmpfs. No swap. |
| CPU | `--cpus 4` | the whole sandbox |
| Scratch | `--tmpfs /tmp:size=1g` | the home and temporary files |

Each command is also held to the workspace's own time, output and size limits, unchanged.

**Processes.** Under gVisor, the process limit binds on the host's cgroup, and gVisor's own threads count against it. On the spike, a limit of 128 left a command 54 tasks, and a limit of 256 left it 117; at 32, Node did not start. A command therefore gets about 45% of the number. 1,280 aims at the macOS machine's 512 for the command. The build measures what a command gets at 1,280 and records it here. If that is under 512, the build raises the number before merging.

So the promise is about the sandbox: past 1,280 host tasks, nothing more starts, and the runner is untouched. The real-container test checks the sandbox at the bound and one past it. It also records the command's count, and fails when that count falls under 512.

**Memory.** 4 GiB matches the macOS machine. The scratch counts against it, so a command that fills `/tmp` has less to allocate.

## Ending a command

Ending a command kills its container by name, with `docker kill`, then removes it with `docker rm -f`. Melian sends no signal to the client, which would leave the container running. This is the Apple adapter's ending, with Docker's words. `ContainerCommand`, which reads the start marker, holds early output and repeats the kill, moves to a module both adapters share, with no second copy.

A container holds no deadline of its own, so if Melian dies mid-command the container runs on until someone kills it. This is the same limit as macOS. On Actions, the runner goes when the job ends.

## Who installs runsc in a round

The round job installs `runsc` itself, as it installs bubblewrap today, before any step holds a login:

1. It fetches a pinned gVisor release from `storage.googleapis.com/gvisor/releases`, and checks it against a SHA-512 committed in the workflow.
2. It runs `runsc install` and restarts the daemon.
3. It pulls the base's image by digest.
4. It runs the containment check below.

If the download, the check, the install, the restart or the pull fails, the step fails and the round ends unreviewed, as a failed containment step ends it today. The round never goes on without gVisor. The spike's installs took 9 to 19 seconds.

That change to `.github/workflows/melian-round.yml` is a pull request of its own, after the adapter merges, since the maintainer reads a workflow change as a policy notice.

## Containment on the runner

`scripts/round-probe-containment.mjs` gains a workspace profile. Before any step holds a login, it plants canaries under the round's login names, in files, the environment and the keyring. It then runs one command through the real `DockerAdapter`, and fails unless all of these hold:

- **Environment.** The command's environment is exactly the image's plus `HOME`, and no `/proc/*/environ` it reads holds a canary.
- **Files.** No path outside the copy reads a canary, and no write outside the copy reaches the host.
- **Network.** No interface but `lo` is up, there is no route, and DNS fails. No TCP connection or UDP datagram reaches a listener on any of the runner's addresses, including `docker0`'s gateway and the registry mirror's.
- **Escalation.** There is no Docker socket, and `sudo` does not run.
- **Runtime.** The daemon lists `runsc`, and the container ran with it, by `docker inspect`'s `HostConfig.Runtime`.

## Which of #802's limits this route closes

Every open follow-up of [the sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), for a workspace that opens under Docker:

| Issue | Limit | Under Docker on gVisor |
|---|---|---|
| [#812](https://github.com/melian-agent/melian/issues/812) | reads the host's session keyring | closed: the spike's keyring canary was not reached, and Docker's seccomp profile refuses `keyctl` |
| [#813](https://github.com/melian-agent/melian/issues/813) | reads another workspace's copy and scratch | closed: only its own copy is mounted, and `/tmp` is its own tmpfs |
| [#814](https://github.com/melian-agent/melian/issues/814) | no process, memory or CPU limit | closed by the limits above |
| [#815](https://github.com/melian-agent/melian/issues/815) | scratch not counted | closed: the scratch is a tmpfs, held by its size and the memory limit |
| [#816](https://github.com/melian-agent/melian/issues/816) | a recipe's image is ignored | closed: the command runs in the image |
| [#817](https://github.com/melian-agent/melian/issues/817) | link targets in listed directories | closed: no host directory is opened |
| [#818](https://github.com/melian-agent/melian/issues/818) | a pnpm store hard-linked into the checkout | does not arise: no host directory is opened |
| [#819](https://github.com/melian-agent/melian/issues/819) | writes into host FIFOs | closed: the root is the image's |
| [#820](https://github.com/melian-agent/melian/issues/820) | the host's `PATH` | closed: the image's `PATH` and programs |
| [#821](https://github.com/melian-agent/melian/issues/821) | unavailable as root | closed: the command runs as 1000:1000 |
| [#822](https://github.com/melian-agent/melian/issues/822) | npm's configuration found by hand | does not arise: no denial list is built |
| [#823](https://github.com/melian-agent/melian/issues/823) | names compared in lower case | does not arise |
| [#829](https://github.com/melian-agent/melian/issues/829) | opened directories checked once | does not arise |
| [#830](https://github.com/melian-agent/melian/issues/830) | credential locations listed by hand | does not arise |
| [#831](https://github.com/melian-agent/melian/issues/831) | hangs when npm's configuration names a FIFO | does not arise: the Docker adapter reads no npm configuration |
| [#832](https://github.com/melian-agent/melian/issues/832) | two test gaps | stays: the tests are sandbox-runtime's |
| [#800](https://github.com/melian-agent/melian/issues/800) | prepare's network | stays, below |

## What stays because the fallback stays

By the maintainer's "802 fallback", a Linux machine without Docker, or without `runsc`, opens workspaces under sandbox-runtime. Every known limit [its decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) lists still holds there, and each issue above stays open for it.

The keyring follow-up, #812, still gates the shell reviewer running by default on a Linux host, as the maintainer ruled on 2026-12-15. This decision reads that gate as holding wherever a workspace would open under sandbox-runtime. A host whose workspace opens under Docker on gVisor never reaches the keyring, so the gate does not apply there. That reading is the builder's, for the maintainer to confirm before #780 makes the shell reviewer a default.

None of the sandbox-runtime issues is closed by this route, since the fallback still has each limit. Each gains a note that it binds only the fallback.

## Known limits

- **Prepare's network, [issue #800](https://github.com/melian-agent/melian/issues/800).** A recipe with prepare commands opens no Docker workspace either, and says why. A Docker bridge network that reaches the internet also reaches the host, through `docker0`'s gateway, and on Blacksmith reaches the runner's registry mirror at `192.168.127.1`. The spike measured `--network none` alone. A network that reaches named hosts and not the host is #800's work, for both routes.
- **The daemon is root.** Whoever can talk to the Docker socket is root on that machine, so the route trusts the daemon and the images it holds.
  - On a developer's machine, this route needs no access the user does not already have.
  - In a round, the job already runs `sudo`, so the socket adds nothing.
  - The Blacksmith daemon pulls through a plain-HTTP mirror. A digest checks what arrives, which is why the image is named by digest alone.
- **gVisor's coverage.** gVisor implements most of Linux's system calls, not all. A command that needs one it lacks fails in the workspace and would pass on the host. The spike ran `npm ci`, `git status` and `tsc`, and timed no whole test suite. gVisor cost about 1.1 to 1.7 times on `npm ci`, and up to about two times on starting Node.
- **The process limit is the sandbox's.** A command does not get the number the flag names, as Limits says.
- **One runtime.** Podman, and Docker under `runc` alone, are not routes. A host with only those falls back to sandbox-runtime.
- **No deadline inside the container.** As on macOS, a container outlives a Melian that dies mid-command.

## Keys

The adapter's `kind` enters the kept prepare result's key, as every adapter's does. For Docker it names `docker`, the daemon's server version and `runsc`'s release, as `docker 28.0.4 runsc release-20261207.4`. It names neither the opened directories, which Docker ignores, nor the daemon's other settings. Prepare cannot run under Docker until #800, so no result is kept under that key yet. [The identity guideline](../guidelines/identity.md)'s row for the kept prepare result changes with the code.

## Size

The spike estimated 120 to 150 changed source lines for the adapter. The design above adds the `--workspace` option, the choice in `melian doctor`, real-container tests, the containment profile and these documents. That puts the whole at about 800 to 950 changed lines. Two pull requests keep each one reviewable:

1. **The adapter.** The shared `ContainerCommand`, `DockerAdapter`, the choice and `--workspace`, `melian doctor`, and the tests, which skip with the reason where Docker or `runsc` is absent. About 600 lines.
2. **The round.** The containment profile, and the round workflow's install, pull and `--workspace docker`. This is the workflow pull request the issue asks for, after the first has merged. About 300 lines.
