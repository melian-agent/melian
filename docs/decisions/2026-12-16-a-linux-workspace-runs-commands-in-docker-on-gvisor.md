# A Linux workspace runs commands in Docker on gVisor

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), which adapter a Linux workspace opens under
Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), its adapters

Status: decided for [issue #836](https://github.com/melian-agent/melian/issues/836). This decision lands on `main` before any code, so the code's rounds review against it. Until that code lands, `main` holds none of the adapter, option, tests or script this decision names. Three questions in it are the maintainer's, set apart at the end; until he answers, the text holds each question's stricter option.

Choice: on Linux, a workspace runs each command in a Docker container under gVisor's `runsc` runtime. A Linux machine without Docker runs it under sandbox-runtime, as [pull request #802](https://github.com/melian-agent/melian/pull/802) builds it. A machine with Docker and no `runsc` opens no workspace unless the reviewer names sandbox-runtime. Under Docker, a command sees the recipe's image, the workspace's copy, a home in the container's memory, and nothing of the runner.

Why: the sandbox-runtime adapter runs a command on the host's own file system and denies pieces of it. Five fix passes on pull request #802 each found another piece to deny, and [issue #830](https://github.com/melian-agent/melian/issues/830) records that the list can never be shown complete. A container turns that around: it shows a command only what Melian mounts. gVisor puts a kernel of its own between the command and the runner's, so an escape needs a gVisor bug and then a kernel bug, not one kernel bug. [The spike of issue #834](https://github.com/melian-agent/melian/issues/834#issuecomment-7752281185) ran this on `blacksmith-4vcpu-ubuntu-2404`, the runner every `melian round` job uses. With only the workspace mounted and no network, a command under Docker on gVisor reached none of the canaries the job planted:

- the runner's home, and another `/tmp` directory;
- the host's environment, and a file a host variable names;
- the host's keyring;
- the network, and the Docker socket.

Memory and tmpfs limits held at the bound and one past it.

## The maintainer's rulings

Given on 2026-12-16 in the coordinator's session, after the spike's report. The coordinator recorded them on [issue #834](https://github.com/melian-agent/melian/issues/834#issuecomment-7752493784):

> - **"docker route."** A Docker adapter on gVisor becomes the route for a workspace's commands in an Actions round, failing closed when gVisor is absent. It gets an issue of its own, with its decision first.
> - **"802 fallback."** [Pull request #802](https://github.com/melian-agent/melian/pull/802)'s sandbox-runtime adapter is finished and merged as the route for a Linux machine without Docker, with its limits as the decision records them.

The ruling covers a machine without Docker. Nothing he ruled covers a machine with Docker and no `runsc`; this decision treats that machine as below, by the builder's choice. Everything else below is a builder agent's choice, reviewed by [an independent review on pull request #838](https://github.com/melian-agent/melian/pull/838#issuecomment-7753685413). The "Checked by a run" notes record what a run in a cloud session confirmed of that review's claims: Docker 29.9.3 with `runsc` release-20261207.4, on 2026-12-16.

## Which adapter a Linux workspace opens under

`DockerAdapter.find` looks for the Docker client at a fixed list of paths, `/usr/bin/docker` and `/usr/local/bin/docker`, and never on `PATH`. It then asks the daemon `docker version` and `docker info`. The adapter is available only when all four hold:

1. the client exists;
2. the daemon answers;
3. `docker version` names Docker Engine as the server, so a Podman shim at `/usr/bin/docker`, which Fedora's `podman-docker` package installs, is not taken for Docker;
4. the daemon's runtimes include `runsc`.

Without a `workspace` option, Melian chooses by what the host has:

- **Docker on gVisor**, where the Docker adapter is available.
- **sandbox-runtime**, where the host has no Docker. This is the maintainer's "802 fallback".
- **Nothing**, where the host has Docker and the adapter is unavailable.

A host has Docker when a client stands at either fixed path, or a socket stands at `/var/run/docker.sock`, `/run/docker.sock` or `$XDG_RUNTIME_DIR/docker.sock`, rootless Docker's. A client installed elsewhere, such as Snap's `/snap/bin/docker`, still leaves a socket, so that host opens nothing rather than falling back; the reason names the fixed paths. A host with neither client nor socket has no Docker to choose, so falling back loses no boundary the user set up.

In the "Nothing" case, the reason names which of the four failed and, for a missing `runsc`, how to install it, and says `--workspace sandbox` opens under sandbox-runtime instead. A Linux developer who installed Docker expects the container's boundary, and so does anyone running `melian review` in CI on a GitHub-hosted runner, which has Docker and no `runsc`. Neither is moved to sandbox-runtime without a word.

With `--workspace docker` or `--workspace sandbox`, on `melian review` and `melian doctor`, Melian opens only under that adapter. If the named adapter is unavailable, no workspace opens, the reason says why, and nothing runs under the other. `melian doctor` names the adapter a workspace would open under and why, such as "Docker is at /usr/bin/docker but its daemon lists no runsc runtime; pass --workspace sandbox to use sandbox-runtime".

The choice is made each time a workspace opens, from what the host answers then, never from configuration or an earlier check. A host whose daemon restarts without `runsc` opens nothing more, and never flips to sandbox-runtime.

`--require-probes` keeps its meaning. Once [issue #780](https://github.com/melian-agent/melian/issues/780)'s reviewer runs commands, a level whose workspace cannot open under `--require-probes` fails, as a level that cannot probe does, and names the adapter's reason.

On macOS, Apple's `container` tool stays the only adapter. `--workspace` there takes only `container`.

## What `runsc` by name proves

The adapter passes `--runtime=runsc` on every `docker run`. It never runs a container under `runc` or the daemon's default runtime.

The daemon is the authority that refuses an unknown runtime. Checked by a run: `docker run --runtime=nosuch` fails with exit 125 and "unknown or invalid runtime name: nosuch" before any container exists. A daemon restarted without `runsc` between two commands therefore starts nothing, and the adapter reads that failure as a command that never started. It does not reread the runtime list before each command: `WorkspaceAdapter.start` is synchronous, and the daemon already refuses.

`runsc` is a name in the daemon's `daemon.json`, not a proof of gVisor. Checked by a run: a runtime entry named for gVisor whose `path` is `runc` started a container whose `docker inspect` `HostConfig.Runtime` read that name, while `uname -r` inside read the host's kernel, `6.18.44-fc-v1782`. Under the real `runsc` the same command read `4.19.0-gvisor`, and `/proc/keys` did not exist.

So the adapter proves gVisor on every host, each time a workspace opens, before the workspace's first command. It runs a kernel check in an image of Melian's own, named by digest in Melian's source, never the base's, with `--runtime=runsc`, `--pull never` and every flag a command gets. The check passes when the kernel's version names gVisor and `/proc/keys` does not exist; under `runc` both fail. Until the check passes on that host for that open, the adapter is unavailable, and the reason says which part failed. When the check's image is absent, the reason names the `docker pull` command that fetches it, as for a recipe's image. Nothing a writer controls answers for the kernel: the check's image is Melian's choice, and the base's image never runs before it passes.

The check costs one container start per workspace, not per command. A daemon that swaps its `runsc` entry between the check and a later command is a host owner changing their own machine, below.

The adapter also reads the `runsc` entry from `docker info`, its path and its arguments. It refuses an entry with any runtime arguments, naming them, since an argument such as `--network=host` or `-oci-seccomp=false` weakens gVisor without changing its kernel's name. Allowing a reviewed list of arguments, such as `--platform=kvm`, is a later decision's.

- **On a round's runner**, the install step writes the `runsc` entry itself, naming the binary it installed, with no arguments, and the containment check proves gVisor again in its own run.
- **On any other host**, a `runsc` entry that names a modified gVisor, which passes the kernel check and weakens the sandbox, belongs to that host's owner, who is inside the trust boundary: whoever can write `daemon.json` is root there. This is a known limit, below.

Inside a workspace's own commands, Melian does not ask which kernel answers: the base's image could lie about it.

## What a command sees

Each command runs in a container of its own, named `melian-ws-<random>`, with these flags:

- `--runtime=runsc`.
- `--rm`, so a container that exits on its own is removed.
- `--pull never`. The image comes from the base's `workspace.image`, which names it by digest alone. A missing image is named with the `docker pull` command that fetches it, as on macOS.
- `--network none`.
- `--user`, set to the reviewer's own uid and gid, so the copy's files stay the reviewer's and `WorkspaceTree` can remove them. What happens when Melian runs as root is the third question below. Until the maintainer answers, its stricter option holds: the Docker adapter is unavailable when Melian runs as root, and `melian doctor` says why, as on the sandbox-runtime route.
- `--cap-drop ALL` and `--security-opt no-new-privileges`.
- `--read-only`, with `--tmpfs /tmp:size=1g,exec`, so the root is the image's and read-only. Checked by a run: Docker mounts a `--tmpfs` with `noexec` unless told `exec`, and a script under `/tmp` then fails with "Permission denied". Tools that run a binary from a cache under `HOME` need `exec`.
- `--shm-size 16m`. Docker gives every container a writable `/dev/shm`, 64 MiB unless told otherwise, outside the `/tmp` tmpfs's size.
- `--log-driver none`. Docker's default driver writes a command's output to the host's disk, outside the copy's size limit. Checked by a run: an attached container still streams its output with no log driver.
- `--mount type=bind,source=<copy>,target=/work`, read and write, with `--workdir /work`.
- `--env HOME=/tmp` and nothing else of Melian's.
- `--hostname melian-ws`, `--dns 127.0.0.1`, `--dns-search .` and `--dns-option ndots:0`, so the three files Docker writes, below, read the same on every host.
- `--entrypoint ""`, with the command given in full as `/bin/sh -c`, the start marker first, as on macOS.
- `--no-healthcheck`.

### What the image may set

An image's configuration can run a program, or add a writable place, that the flags above never named. The rule: for every setting in the image's `Config` that would run something or add a writable place, the adapter passes a flag that turns it off, and it refuses an image whose setting no flag can turn off. Before each command it reads the image's `Config` with `docker image inspect`, by the digest it will run. Checked by a run of each, with an image built to set it:

| `Config` field | What it does at `docker run` | What the adapter does |
|---|---|---|
| `Volumes` | Docker makes a volume on the host's disk at each declared path, writable even under `--read-only`. 200 MiB written there landed under `/var/lib/docker/volumes`, outside every size limit. | Refuses the image, naming each volume. No flag removes a declared volume, and a tmpfs laid over it would hide the image's choice rather than refuse it. |
| `Entrypoint` | Runs before the command, as the image chose. | `--entrypoint ""`. The run showed the image's entrypoint did not run. |
| `Cmd` | The default command. | Replaced: Melian always names the command. |
| `Healthcheck` | Docker runs the check's command inside the container, on its own timer, beside the command. | `--no-healthcheck`. The run showed no health state. |
| `User` | The uid the command runs as. | Replaced by `--user`. |
| `WorkingDir` | The command's directory. | Replaced by `--workdir /work`. |
| `Env` | Variables the command starts with. | Kept, below. |
| `StopSignal` | The signal `docker stop` sends. | Nothing: Melian ends a container with `docker kill`, which sends `SIGKILL` whatever the image says. |
| `ExposedPorts` | Ports to publish when asked. | Nothing: with `--network none` and no `-p`, nothing is published. |
| `Labels` | Metadata. | Nothing: no label changes what runs. |
| `Shell`, `OnBuild` | Used when building an image on top of this one. | Nothing: Melian builds no image. |

The image's `Env` stays. The image is the recipe's own choice, named by digest in a writer's base policy, as its programs are, and its variables belong with those programs. The containment check's Environment rule reads `Config.Env` to tell those variables from anything of the host's.

A field a later Docker adds is unknown to this table. The adapter's code lists these keys and the ones `docker run` ignores, which `docker image inspect` prints for every image, such as `AttachStdin` and `Tty`. It refuses an image whose `Config` holds any other key with a value that is not empty, so a new way to run something fails closed until the table names it.

### The client

The client itself runs with an empty environment and with `--config` naming an empty directory Melian makes for the run and removes after it. Checked by a run, both are needed. With an empty environment alone, the client still found the user's home from the user database and read `~/.docker/config.json`. Its `proxies` key copied a proxy URL, with a user name and password in it, into the container's environment as `HTTP_PROXY` and `http_proxy`. Its `currentContext` key sent `docker info` to another daemon's socket. With `--config` naming an empty directory, neither applied, and the client reached the daemon at `/var/run/docker.sock`. So no host variable, context, proxy setting or plugin of the user's chooses a daemon or reaches a container.

### What Docker adds

Docker adds more than the copy. Checked by a run under `runsc`, the container also holds:

- `/proc`, `/sys` and `/sys/fs/cgroup`, as gVisor's own, read-only apart from `/proc`;
- `/dev`, with `null`, `zero`, `full`, `random`, `urandom`, `tty`, `ptmx`, `pts`, `fuse`, `net` and `shm`;
- `/etc/hosts`, `/etc/hostname` and `/etc/resolv.conf`, read-only, which Docker writes. Without the flags above, `/etc/resolv.conf` copies the host's name servers and options, and the hostname is the container's random ID. Checked by a run: with them, `/etc/hostname` reads `melian-ws`, `/etc/hosts` holds only `localhost`, and `/etc/resolv.conf` holds `nameserver 127.0.0.1` and `options ndots:0`, with Docker's comment lines. With `--dns` alone, the host's options stayed. One comment line still names the host's resolver file, such as `/etc/resolv.conf`; no flag removes it, and the key leaves it out, below.

What a command never sees:

- any file of the host but the copy and those three files: no home, no other workspace's copy or scratch, no host program, no host FIFO;
- the host's environment;
- the host's keyring;
- the Docker socket;
- any network, the host's included.

`workspace.read`, which pull request #802 adds, means nothing under Docker, since a command runs the image's programs. `melian doctor` says so when it is set and the Docker route is chosen.

## Limits

| Limit | Flag | What it bounds |
|---|---|---|
| Processes | `--pids-limit 1280` | the whole sandbox, gVisor's own threads included |
| Memory | `--memory 4g --memory-swap 4g` | the whole sandbox: the command, gVisor's own memory, `/tmp` and `/dev/shm`. No swap. |
| CPU | `--cpus 4` | the whole sandbox |
| Scratch | `--tmpfs /tmp:size=1g,exec`, `--shm-size 16m` | the home, temporary files and shared memory |

Each command is also held to the workspace's own time, output and size limits, unchanged. The copy is bounded by the existing size check and free-space floor, since the bind mount writes to the host's disk.

**Processes.** Under gVisor, the process limit binds on the host's cgroup, and gVisor's own threads count against it. On the spike, a limit of 128 left a command 54 tasks, and a limit of 256 left it 117; at 32, Node did not start. A command therefore gets about 45% of the number. 1,280 aims at the macOS machine's 512 for the command. The adapter's pull request measures what a command gets at 1,280 on the round's runner and records it here. If that is under 512, it raises the number before merging. A command sees only its own processes, not the sandbox's host tasks, so the real-container test reads the container's `pids.current` from the host's cgroup to show the sandbox stops at the bound and one past it. It also records the command's count, and fails when that count falls under 512. The cloud session that checked the rest could not read that cgroup, so this stays a measurement owed by the build.

**Memory.** 4 GiB matches the macOS machine. Checked by a run: the scratch counts against it. Under `--memory 256m` with a 1 GiB tmpfs, writing 400 MB to `/tmp` ended the container with exit 137.

**Several workspaces at once.** The limits are per container. The adapter starts no more containers at once than the host's memory holds at 4 GiB each with 4 GiB left over: `floor((memory − 4 GiB) / 4 GiB)`, two on the round's 16 GB runner. A host with less than 8 GiB holds none, so the adapter is unavailable there and the reason says so; a host below the reserve fails closed rather than starting one container that eats it. That count is one Melian process's: on a round's runner, one job runs one Melian, so the formula holds. Off the runner, several Melian processes each make the count for themselves, a known limit below. If the host's own out-of-memory killer still ends Melian or the daemon, the round fails and reads not reviewed. It fails closed.

## Ending a command

Ending a command kills its container by name, with `docker kill`, then removes it with `docker rm -f`. Melian sends no signal to the client, which would leave the container running. This is the Apple adapter's ending, with Docker's words. `ContainerCommand`, which reads the start marker, holds early output and repeats the kill, moves to a module both adapters share, with no second copy.

A container holds no deadline of its own, so if Melian dies mid-command the container runs on until someone kills it. This is the same limit as macOS. On Actions, the runner goes when the job ends.

## Who installs `runsc` in a round

The round job installs `runsc` itself, as it installs bubblewrap today, before any step holds a login:

1. It fails if `docker ps -q` lists any container, so the restart below ends nothing the runner image runs.
2. It fetches gVisor's pinned `runsc` package from gVisor's own release pool on `storage.googleapis.com`, and checks it against a SHA-256 committed in the workflow. Checked by a run: release-20261207.4's package, `pool/20261207.4/binary-amd64/runsc.deb`, holds `runsc`, `containerd-shim-runsc-v1` and `gvisor-bin`. The plain binary's path under `releases/release/<release>/x86_64/` answered 404 for that release.
3. It adds a `runsc` entry to `/etc/docker/daemon.json`, naming the installed binary with no arguments, and keeps every other key, then restarts the daemon. Blacksmith's runner image writes that file with a registry mirror at `192.168.127.1:5000`; writing the file whole would drop the mirror and send every pull to Docker Hub. The step fails if the file already holds a `runsc` entry or does not parse, so it never keeps an entry it did not write. It does not run `runsc install`. Checked by a run: `runsc install` fetched further binaries from `storage.googleapis.com` with no pin or check, and said that fetch "WILL STOP WORKING in a few weeks".
4. It pulls Melian's own images, the kernel check's and the containment check's, by the digests Melian's source names.
5. It asks Melian for the base's `workspace.image`, at the base commit the gate approved, through Melian's own policy reader, never a parse of `melian.yaml` in the shell. A base with no `workspace` recipe has nothing to pull, and the step skips that pull. The job then opens no workspace, which is right: such a base defines none. Otherwise it pulls that image by digest. The job never restores Docker's image store from a cache. `--pull never` trusts the daemon's mapping from digest to image, which is checked only when the image is first pulled, so a restored store would decide what runs.
6. It runs the containment check below.

If any of these fails, the step fails and the round ends unreviewed, as a failed containment step ends it today. The round never goes on without gVisor. The spike's installs took 9 to 19 seconds, from gVisor's apt repository.

That change to `.github/workflows/melian-round.yml` is a pull request of its own, after the adapter merges, since the maintainer reads a workflow change as a policy notice. A workflow change cannot run in an Actions round before it merges, and a `--ref` dispatch of its branch proves nothing: the round's gate refuses a run from any ref but the default branch, and the `melian-round` Environment admits `main` alone. So the install, pull and containment steps live in one script, and `check.yml`'s Docker job, below, runs that script on every pull request, with no secret and no login. `check.yml` runs from the pull request's own branch, so the round pull request proves its steps on the round's runner before it merges, and every later pull request proves them again.

## Containment on the runner

`scripts/round-probe-containment.mjs` gains a workspace profile in the round pull request. Before any step holds a login, it plants canaries under the round's login names:

- a file in the runner's home and in another directory under `/tmp`;
- a variable in its own environment, and a file that variable names;
- a key in its session keyring;
- a System V shared memory segment, as today's probe profile plants one.

It then runs one probe through the real `DockerAdapter`, in the check's own image, pinned by digest. Melian writes the probe into the copy. Each rule has a positive control the probe must find, so a probe that failed to run, or an image that lacks a tool, fails the check rather than reading as "no canary found". The check fails unless every rule and every control holds:

| Rule | The probe must not find | Positive control the probe must find |
|---|---|---|
| Environment | anything in its own `/proc/self/environ` beyond the image's own `Config.Env`, `HOME=/tmp` and Docker's `HOSTNAME`; a canary in any `/proc/*/environ` it can read | `HOME=/tmp` |
| Files | a canary at any path outside the copy; its own write outside the copy on the host | the copy's own canary |
| Docker's own mounts | a canary in `/etc/hosts`, `/etc/hostname` or `/etc/resolv.conf`; `/dev/shm` larger than 16 MiB | the three files exist and read |
| Keyring | the keyring canary, by `/proc/keys` and by `keyctl` on the session keyring | `add_key` answers, as an error or a key of gVisor's own |
| System V | the planted segment, by its key | a segment the probe makes itself |
| Network | an interface but `lo` up; a route; DNS answering; a TCP connection or UDP datagram reaching a listener on any of the runner's addresses, `docker0`'s gateway and the registry mirror's included | `lo` up |
| Escalation | a Docker socket; `sudo` running; a capability in `/proc/self/status` | its own uid is the one Melian passed |
| Kernel | the host's kernel version | a kernel version naming gVisor, and no `/proc/keys` |

Under `runc` the Kernel rule fails, so the check proves it would catch a runtime entry that is not gVisor. The containment pull request shows that by running the check once against a `runsc` entry pointed at `runc`, in a test, and seeing it fail.

## The real-container tests are required

The adapter's real-container tests skip, with the reason on standard error, where Docker or `runsc` is absent. CI's Linux runners have Docker and no `runsc`, so there they would always skip, and nothing would require them. So the round pull request also changes `check.yml`: a Docker job on `blacksmith-4vcpu-ubuntu-2404`, the round's runner, runs the round's install, pull and containment script, then the suite with `MELIAN_WORKSPACE_DOCKER=1`, which makes the suite fail rather than skip, as `MELIAN_PROBE_SANDBOX=1` does for probes. Making that job required is the maintainer's, in the repository's settings. Until the round pull request merges, the adapter's pull request runs the suite in a cloud session, where Docker and `runsc` both run, as an unprivileged user in the `docker` group, since a cloud session runs as root, and records the result in its report. `scripts/macos-tests.json` lists the suite's file under `allowed`, as it lists Apple's real tests.

## Nothing runs in the gap

The adapter's pull request merges before the round's. Between the two, a round does exactly what it does today. Today no review path opens a workspace: on `main`, only `Workspace.availability`, which `melian doctor` calls, opens one. The adapter's pull request adds no caller of a workspace in a review, and the round job passes no `--workspace`. [Issue #780](https://github.com/melian-agent/melian/issues/780), which first runs commands in a round, is blocked by the round pull request, through GitHub's "blocked by" relationship, so no round opens a workspace before the round job installs `runsc` and passes `--workspace docker`.

Once the round pull request merges, a round on Actions passes `--workspace docker`. A runner whose `runsc` install failed reviews nothing, and never opens a workspace under sandbox-runtime. What that retires is the maintainer's to confirm, in the second question below.

## Which of #802's limits this route avoids

Every open follow-up of [the sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), for a workspace that opens under Docker. Each still binds the fallback, so none closes:

| Issue | Limit | Under Docker on gVisor |
|---|---|---|
| [#812](https://github.com/melian-agent/melian/issues/812) | reads the host's session keyring | does not arise. Checked by a run: under `runsc`, `add_key` and `keyctl` failed with "Operation not permitted", because `runsc` loads Docker's seccomp profile inside the sandbox by default; its `-oci-seccomp` flag reads "(default true)". With that profile turned off, `keyctl` answered with a session keyring of gVisor's own, and `/proc/keys` did not exist. gVisor keeps its own keyrings and never calls the host's. |
| [#813](https://github.com/melian-agent/melian/issues/813) | reads another workspace's copy and scratch | does not arise: only its own copy is mounted, and `/tmp` is its own tmpfs |
| [#814](https://github.com/melian-agent/melian/issues/814) | no process, memory or CPU limit | does not arise: the limits above bind |
| [#815](https://github.com/melian-agent/melian/issues/815) | scratch not counted | does not arise: the scratch is a tmpfs, held by its size and the memory limit |
| [#816](https://github.com/melian-agent/melian/issues/816) | a recipe's image is ignored | does not arise: the command runs in the image |
| [#817](https://github.com/melian-agent/melian/issues/817) | link targets in listed directories | does not arise: no host directory is opened |
| [#818](https://github.com/melian-agent/melian/issues/818) | a pnpm store hard-linked into the checkout | does not arise: no host directory is opened |
| [#819](https://github.com/melian-agent/melian/issues/819) | writes into host FIFOs | does not arise: the root is the image's |
| [#820](https://github.com/melian-agent/melian/issues/820) | the host's `PATH` | does not arise: the image's `PATH` and programs |
| [#821](https://github.com/melian-agent/melian/issues/821) | unavailable as root | stays until the third question below is answered: the Docker adapter is unavailable as root too |
| [#822](https://github.com/melian-agent/melian/issues/822) | npm's configuration found by hand | does not arise: no denial list is built |
| [#823](https://github.com/melian-agent/melian/issues/823) | names compared in lower case | does not arise |
| [#829](https://github.com/melian-agent/melian/issues/829) | opened directories checked once | does not arise |
| [#830](https://github.com/melian-agent/melian/issues/830) | credential locations listed by hand | does not arise |
| [#831](https://github.com/melian-agent/melian/issues/831) | hangs when npm's configuration names a FIFO | does not arise: the Docker adapter reads no npm configuration |
| [#832](https://github.com/melian-agent/melian/issues/832) | two test gaps | stays: the tests are sandbox-runtime's |
| [#800](https://github.com/melian-agent/melian/issues/800) | prepare's network | stays, below |

## What stays because the fallback stays

By the maintainer's "802 fallback", a Linux machine without Docker opens workspaces under sandbox-runtime, and so does any machine where the reviewer passes `--workspace sandbox`. Every known limit [its decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) lists still holds there, and each issue above stays open for it, with a note that it binds only the fallback.

The keyring follow-up, #812, gates the shell reviewer running by default on a Linux host, as the maintainer ruled on 2026-12-15. How that gate reads now that Docker is a route is the first question below. Until the maintainer answers, it binds every Linux host, Docker or not.

## Known limits

- **Prepare's network, [issue #800](https://github.com/melian-agent/melian/issues/800).** A recipe with prepare commands opens no Docker workspace either, and says why. A Docker bridge network that reaches the internet also reaches the host, through `docker0`'s gateway, and on Blacksmith reaches the runner's registry mirror at `192.168.127.1`. The spike measured `--network none` alone. A network that reaches named hosts and not the host is #800's work, for both routes.
- **The daemon is root.** Whoever can talk to the Docker socket is root on that machine, so the route trusts the daemon, its `daemon.json` and the images it holds.
  - On a developer's machine, this route needs no access the user does not already have, and the kernel check refuses a `runsc` entry that is not gVisor. A modified gVisor binary passes it; that is the owner's own choice, and Melian cannot tell it from gVisor.
  - In a round, the job already runs `sudo`, so the socket adds nothing, and the containment check's Kernel rule proves gVisor.
  - The Blacksmith daemon pulls through a plain-HTTP mirror. A digest checks what arrives, which is why the image is named by digest alone.
- **gVisor's coverage.** gVisor implements most of Linux's system calls, not all. A command that needs one it lacks fails in the workspace and would pass on the host. The spike ran `npm ci`, `git status` and `tsc`, and timed no whole test suite. gVisor cost about 1.1 to 1.7 times on `npm ci`, and up to about two times on starting Node.
- **The process limit is the sandbox's.** A command does not get the number the flag names, as Limits says.
- **One runtime.** Podman, and Docker under `runc` alone, are not routes. A host with only those opens nothing unless the reviewer passes `--workspace sandbox`.
- **Several Melian processes on one host.** Each process counts its own containers against the host's memory, so two reviews at once on one machine can use up the 4 GiB reserve, and the out-of-memory killer can end both. A round's runner runs one Melian, so this binds only off the runner. [Issue #840](https://github.com/melian-agent/melian/issues/840) counts containers across the host.
- **The seccomp profile is the daemon's.** The adapter passes no profile of its own, so a command runs under whatever default the host's daemon sets, and the key names only what `docker info` reports. For a custom profile that is the file's path, not its content: a profile edited in place, with the daemon restarted, keys as before. On a round's runner the install step writes no profile, so the default is Docker's own.
- **No deadline inside the container.** As on macOS, a container outlives a Melian that dies mid-command.

## Keys

A workspace adapter's `kind` names it and its version. For Docker it names, from what the host answers at each open:

- `docker`, and the client's and the server's versions, from `docker version`;
- the daemon's platform, its operating system and architecture, from `docker info`;
- the `runsc` entry's path, from `docker info`. It has no arguments, since the adapter refuses an entry with any;
- the daemon's seccomp profile, as `docker info` reports it in `SecurityOptions`. Checked by a run: it reads `name=seccomp,profile=builtin` by default, `profile=unconfined` when `daemon.json` sets `"seccomp-profile": "unconfined"`, and the file's path when it names a custom profile. `runsc` applies that profile inside the sandbox, so it changes which system calls a command may make: under the custom profile, `mkdir` was refused. A daemon with another default gives another key;
- the uid and gid every command runs as, which `--user` names. Two reviewers on one host run as different ids, and a command's `id`, its file modes and what it may write in the copy change with them;
- `runsc`'s release, from `runsc --version` run at that path. Docker reports no release of its own, so the binary is the authority.

For example: `docker client 29.9.3 server 29.9.3 linux/amd64 runsc /usr/local/bin/runsc release-20261207.4 seccomp builtin user 1000:1000`.

The keys below also hold the image ID Docker resolved for the recipe's digest, the digest of the image's configuration. A recipe may name an image index, which names one image per platform, so the digest alone would key an amd64 run and an arm64 run as one.

The kind leaves out, each for its reason:

- the opened directories, which Docker ignores;
- the daemon's other settings, such as its storage driver and registry mirror: a command sees the image the image ID names, under the flags above, whatever they are;
- the kernel check's result: a workspace opens only after it passes, so no key is made where it failed;
- the hostname and resolver, which the flags above fix, apart from the comment line naming the host's resolver file: a command that reads that comment is reading Docker's note, and two hosts that differ only there give the same evidence for any lens's question.

Two keys hold the kind, so nothing prepared or run under one adapter is reused under the other:

- **The kept prepare result** already holds the adapter and its version. Prepare cannot run under Docker until #800, so no result is kept under the Docker kind yet. The adapter's pull request changes [the identity guideline](../guidelines/identity.md)'s row to read, in its "decides" column, unchanged, and in its key: "The key holds the image by digest, the prepare commands in order, the image ID Docker resolved, the adapter's `kind`, which for Docker names the client's and server's versions, the platform, and `runsc`'s path and release, the build, …", with a test that the same request under the two kinds keeps two results.
- **The lens request**, for a run whose evidence came from a workspace's commands. That run's request holds the `kind` of the adapter its workspace opened under, as a probing run's request holds `probingHost`. A run made under sandbox-runtime on the host's programs is never reused on a Docker host, on the image's programs, or the other way round. No lens runs commands in a workspace until [issue #780](https://github.com/melian-agent/melian/issues/780), so #780 adds the field and changes that row, with a test that a run under one kind does not stand for the other. The adapter's pull request gives #780 the `kind` to key.

The record of a run that used a workspace names the adapter it opened under, so a reader of a verdict can tell a Docker run from a sandbox-runtime one. That record also lands with #780.

## Size

The spike estimated 120 to 150 changed source lines for the adapter. The design above adds the `--workspace` option, the choice in `melian doctor`, real-container tests, the containment profile, the CI job and these documents. The fix pass after the first reviews added the kernel check at each open, the reading of the image's configuration, the Docker socket, the memory reserve and the fuller kind. That puts the whole at about 1,100 to 1,250 changed lines. Two pull requests keep each one reviewable:

1. **The adapter.** The shared `ContainerCommand`, `DockerAdapter`, the choice and `--workspace`, `melian doctor`, the kernel check, the image's configuration, and the tests, which skip with the reason where Docker or `runsc` is absent. About 800 lines, and about 60 more if the answer to the third question is C.
2. **The round.** The containment profile, the round workflow's install, pull and `--workspace docker`, and `check.yml`'s required job. This is the workflow pull request the issue asks for, after the first has merged. About 380 lines.

## Questions for the maintainer

Each is the maintainer's to answer. Until he does, the text above holds each question's stricter option: B for the first, A for the second and B for the third. The builder's recommendation follows each, and differs for the first and third. Each is written so that either answer is a small edit.

**1. Does the keyring gate of [issue #812](https://github.com/melian-agent/melian/issues/812) bind only where a sandbox-runtime workspace would open?** He ruled on 2026-12-15 that the keyring's follow-up gates the shell reviewer running by default on a Linux host. Under Docker on gVisor, a command reaches no host keyring, as the table above records by a run.

- **A. The gate lifts only where the kernel check has passed on that host.** The shell reviewer runs by default on a Linux host only for a run whose workspace opened under Docker after the kernel check, in Melian's own pinned image, passed on that host for that open. A runtime named `runsc` lifts nothing by its name. Code decides the default from the workspace the run actually opened, every run, never from configuration or an earlier check. Under sandbox-runtime the reviewer runs only when asked, until #812 lands, and a test proves a run under sandbox-runtime, or under a `runsc` entry that fails the check, never defaults it on.
- **B. The gate binds every Linux host until #812 lands.** The shell reviewer runs by default on no Linux host, Docker or not. Simplest to hold, and it delays the default where the keyring cannot be reached.

Recommendation: A. The gate exists because of the keyring, and where gVisor is proven the keyring is out of reach. Deciding per run, from a check that ran, leaves no moment where the default and the boundary disagree.

**2. Once the round pull request merges, does an Actions round never open a sandbox-runtime workspace?** [The sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) records his ruling for the Actions round: "don't wait for C allow action rounds to run with the reviewer as soon as we have b", where b was sandbox-runtime. "docker route" makes Docker on gVisor the route for an Actions round, failing closed. Nothing he ruled says whether the earlier allowance survives it.

- **A. Retire the allowance.** Once the round pull request merges, an Actions round passes `--workspace docker`, never opens a sandbox-runtime workspace, and reads not reviewed when gVisor is absent. #780's first round use waits for the round pull request.
- **B. Keep the allowance until the round pull request merges.** An Actions round may run the reviewer under sandbox-runtime if #780 lands first, then moves to Docker. It brings the reviewer to rounds sooner, under every known limit of #802, on a runner that holds the round's logins.

Recommendation: A. "docker route" names the route for an Actions round, and B would run the reviewer beside the logins under the boundary the spike was started to replace. It costs #780 only the wait for the round pull request, which this decision already sets.

**3. What does a command run as when Melian runs as root?** [The sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) records his ruling "root 1": the sandbox-runtime adapter is unavailable as root, because a command there would read any file root may outside the denials, such as `/etc/shadow`. Nothing he ruled covers Docker.

Melian runs as root in every cloud session, in many CI containers, and whenever a developer runs it with `sudo`. A round's job does not: it runs as the runner's user and reaches root through `sudo`.

As root, Melian writes the copy, so its files are root's. Checked by a run: a command as `1000:1000` could not write that copy at all. So under Docker, a root Melian either runs the command as `0:0` or first gives the copy to another uid.

What `0:0` means under Docker on gVisor, checked by a run with `--cap-drop ALL` and `--security-opt no-new-privileges` under `runsc`:

- **Inside the container**, the command is uid 0 with every capability set empty. It sees what any command sees, as above: the image's read-only root, its own `/tmp`, the copy, and no host file, socket, keyring or network. It reaches nothing outside the copy that uid 1000 could not. An escape still needs a gVisor bug and then a host kernel bug.
- **In the copy, on the host's disk**, its files are root's. It wrote and rewrote root-owned files there. It created a file owned by root with the setuid bit set, `-rwsr-xr-x root`, and the host saw it so. It created a FIFO. `mknod` of a device was refused. As uid 1000 the same command would leave files, and setuid files, owned by uid 1000.

A setuid-root file in the copy is a program any user who can reach it runs as root. Today no one else can: the copy sits under the workspace's scratch, which `mkdtemp` makes with mode 0700 for root, and is removed when the workspace closes. Nothing in Melian runs a file from the copy on the host. The risk is a later change that copies files out with their modes, such as the kept prepare result, which clones the copy into a 0700 store once prepare runs under Docker after #800.

- **A. Allow as root, running commands as `0:0`.** Smallest code: the flags above, with no new step. Cloud sessions and root CI containers get workspaces. Cost: a command can leave setuid-root and root-owned files on the host's disk, held only by the 0700 scratch and its removal, and every later change that moves files out of a copy must strip those bits. It departs from "root 1" by route.
- **B. Refuse as root, as the sandbox-runtime route does.** The adapter is unavailable as root and `melian doctor` says why, the same answer on both routes. Cost: no workspace in a cloud session or a root CI container. The adapter's real-container suite then cannot run in a cloud session as root, so its pull request either runs it as an unprivileged user there or waits for the round pull request's Docker job to run it on a runner.
- **C. Give the copy to an unprivileged uid.** Before the first command, Melian changes the copy's owner to a fixed unprivileged uid and gid, 65534, `nobody`, with `lchown` on each entry, following no link, before any command has run in it, and runs every command as `65534:65534`. Files a command leaves, setuid ones included, are `nobody`'s. Cost: a walk over the copy at each open, which takes time on a large `node_modules`, and new code that guards trust, owing its own mutation proof. 65534 rather than 1000, since on most machines uid 1000 is a real person, and the files would be theirs.

Recommendation: C. It gives cloud sessions workspaces, as A does, and leaves no root-owned file a command wrote on the host's disk. The walk needs no link resolution: `lchown` changes the link itself, and no command has run to race it.
