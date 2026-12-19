# A Linux workspace runs commands in Docker on gVisor

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), which adapter a Linux workspace opens under
Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), its adapters

Status: decided for [issue #836](https://github.com/melian-agent/melian/issues/836). This decision lands on `main` before any code, so the code's rounds review against it. Until that code lands, `main` holds none of the adapter, option, tests or script this decision names. The maintainer answered its three questions on 2026-12-16, and read the last round's findings.

Choice: on Linux, a workspace runs each command in a Docker container under gVisor's `runsc` runtime. Where Docker on gVisor is unavailable, a workspace for a trusted head, one a writer pushed or one the reviewer vouched for with `--trust-head`, opens under sandbox-runtime, as [pull request #802](https://github.com/melian-agent/melian/pull/802) builds it. For an untrusted head, such as a contributor's pull request from a fork, only Docker on gVisor opens. Under Docker, a command sees the recipe's image, the workspace's copy, a home in the container's memory, and nothing of the runner.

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

He answered the decision's three questions on 2026-12-16, in the coordinator's session. The coordinator recorded the answers [on this pull request](https://github.com/melian-agent/melian/pull/838#issuecomment-7757246040):

> 1. **The keyring gate of [issue #812](https://github.com/melian-agent/melian/issues/812): "gate per adapter, proved".** The gate lifts only on a host where the kernel check in Melian's own pinned image has shown gVisor. A runtime's name lifts nothing.
> 2. **Whether a round may fall back to the sandbox-runtime adapter: "fallback is fine when --trust head is on, otherwise enforce secure".** [...] where the reviewer has vouched for the head's code with `--trust-head`, a Linux workspace may open under sandbox-runtime when Docker on gVisor is unavailable; for any other head, Docker on gVisor is required and nothing else opens.
> 3. **Running as root: "chown the copy".** Melian hands the workspace copy to an unprivileged user and the command always runs as that user.

He then said what "trust head on" means, [recorded on this pull request](https://github.com/melian-agent/melian/pull/838#issuecomment-7757453014): "the idea is in that in the future, when reviewing a contributor's PR (untrusted) we must ensure only the most secure configuration. Right now, we only run an actions round on a writer's code, but that may not be the case in the future." The coordinator reads it as: a trusted head, one a writer pushed or one the reviewer vouched for with `--trust-head`, may fall back to sandbox-runtime; an untrusted head gets only Docker on gVisor, proved by the kernel check, and a round that cannot have it ends unreviewed. The 2026-12-13 allowance for Actions rounds therefore stands for a writer's head.

The second answer settles a machine without Docker and a machine with Docker and no `runsc` alike: each falls back for a trusted head and opens nothing for an untrusted one. Everything else below is a builder agent's choice, reviewed by [an independent review on pull request #838](https://github.com/melian-agent/melian/pull/838#issuecomment-7753685413). The "Checked by a run" notes record what a run in a cloud session confirmed of that review's claims: Docker 29.9.3 with `runsc` release-20261207.4, on 2026-12-16.

## Which adapter a Linux workspace opens under

`DockerAdapter.find` looks for the Docker client at a fixed list of paths, `/usr/bin/docker` and `/usr/local/bin/docker`, and never on `PATH`. It then asks the daemon `docker version` and `docker info`. The adapter is available only when all four hold:

1. the client exists;
2. the daemon answers;
3. `docker version` names Docker Engine as the server, so a Podman shim at `/usr/bin/docker`, which Fedora's `podman-docker` package installs, is not taken for Docker;
4. the daemon's runtimes include `runsc`, with a `path`. An entry set up as a containerd shim, with a `runtimeType` and no `path`, names no binary whose release the key can hold, below, so it fails this condition with the closed cause `runsc-no-path`: a trusted head falls back and an untrusted head opens nothing, by the coordinator's choice of approach on 2026-12-20. The adapter's tests show such an entry never builds a `kind`.

Without a `workspace` option, Melian chooses by the host and by whether the head's code is trusted, by the maintainer's answers "fallback is fine when --trust head is on, otherwise enforce secure" and "we must ensure only the most secure configuration" for a contributor's pull request:

- **Docker on gVisor**, where the Docker adapter is available, for every head.
- **sandbox-runtime**, where the Docker adapter is unavailable and the head is trusted. The reason Docker was unavailable is kept with the run, below.
- **Nothing**, where the Docker adapter is unavailable and the head is untrusted. The reason names which of the four conditions failed and, for a missing `runsc`, how to install it. A round that gets nothing reads not reviewed.

Trust comes from the authority that already decides whether a head's code may run: the `WriterTrust` the workspace is opened with, read with the base policy's `trust.writers` as `Workspace` reads them. A head is trusted when that answer is `trusted` by the reviewer, through `--trust-head`, or by a writer while `trust.writers` holds. Neither the flag's presence nor git metadata decides it, and an absent, unknown or refused answer is untrusted. Today `Workspace` refuses an untrusted head before any adapter is asked, so the third line binds from the day a workspace opens for a contributor's head; the adapter choice is coded and tested now all the same, so that day changes no adapter code.

Whether the host has Docker at all decides nothing: a host without Docker and a host with Docker and no `runsc` fall back alike for a trusted head and open nothing for an untrusted one. So the adapter no longer looks for a Docker socket.

With `--workspace docker`, on `melian review` and `melian doctor`, Melian opens only under Docker on gVisor, and no head falls back. With `--workspace sandbox`, it opens only under sandbox-runtime, and only for a trusted head; for an untrusted head nothing opens and the reason says why. If the named adapter is unavailable, no workspace opens and nothing runs under the other. `melian doctor` names the adapter a workspace would open under for each kind of head, and why, such as "a trusted head opens under sandbox-runtime, since Docker's daemon lists no runsc runtime; an untrusted head opens none".

The choice is made each time a workspace opens, from what the host answers then and the trust of that run's head, never from configuration or an earlier check. A run resumed after a crash reopens its workspace under the adapter chosen then, which can differ from the one it opened under first, by the maintainer's answer of 2026-12-19, "resume any"; an untrusted head still gets Docker on gVisor or nothing. A host whose daemon restarts without `runsc` opens nothing more for an untrusted head.

A fallback is never silent. Every run that opens a workspace records the `kind` of the adapter each open used, in order, below, so a run whose adapter changed across a resume says so. A run that fell back also records that it did and the reason Docker on gVisor was unavailable. The round's verdict and its comment show it, as a line of the run, and `melian doctor` and the run's record say so, so a reader of a verdict can tell a Docker run from a fallback. A fallback opens sandbox-runtime, so the keyring gate of [issue #812](https://github.com/melian-agent/melian/issues/812) still binds it: the shell reviewer runs there only when asked, never by default, until #812 lands.

`--require-probes` keeps its meaning. Once [issue #780](https://github.com/melian-agent/melian/issues/780)'s reviewer runs commands, a level whose workspace cannot open under `--require-probes` fails, as a level that cannot probe does, and names the adapter's reason.

On macOS, Apple's `container` tool stays the only adapter. `--workspace` there takes only `container`.

## What `runsc` by name proves

The adapter passes `--runtime=runsc` on every `docker run`. It never runs a container under `runc` or the daemon's default runtime.

The daemon is the authority that refuses an unknown runtime. Checked by a run: `docker run --runtime=nosuch` fails with exit 125 and "unknown or invalid runtime name: nosuch" before any container exists. A daemon restarted without `runsc` between two commands therefore starts nothing, and the adapter reads that failure as a command that never started. It does not reread the runtime list before each command: `WorkspaceAdapter.start` is synchronous, and the daemon already refuses.

`runsc` is a name in the daemon's `daemon.json`, not a proof of gVisor. Checked by a run: a runtime entry named for gVisor whose `path` is `runc` started a container whose `docker inspect` `HostConfig.Runtime` read that name, while `uname -r` inside read the host's kernel, `6.18.44-fc-v1782`. Under the real `runsc` the same command read `4.19.0-gvisor`, and `/proc/keys` did not exist.

So the adapter proves gVisor on every host, each time a workspace opens, before the workspace's first command. It runs a kernel check in an image of Melian's own, named by digest in Melian's source, never the base's, with `--runtime=runsc`, `--pull never` and every flag a command gets. The check passes when the kernel's version names gVisor and `/proc/keys` does not exist; under `runc` both fail. Until the check passes on that host for that open, the adapter is unavailable, and the reason says which part failed. When the check's image is absent, the reason names the `docker pull` command that fetches it, as for a recipe's image. Nothing a writer controls answers for the kernel: the check's image is Melian's choice, and the base's image never runs before it passes.

The check costs one container start per workspace, not per command. It is a container, so it takes one of the slots below like a command, and its wait for a slot counts against the deadline of the command it precedes. A daemon that swaps its `runsc` entry between the check and a later command is a host owner changing their own machine, below.

The adapter refuses no `runsc` entry for its runtime arguments or its configuration file, by the maintainer's answer of 2026-12-19, "838 drop arguments refusal". The daemon's runtime configuration is the machine's owner's: an argument such as `--network=host`, or a `runsc.toml` named by a shim entry's options, can weaken gVisor without changing its kernel's name, and the owner who sets one weakens their own machine. That is the known limit below, "The daemon's configuration is the machine's owner's", by his answer of the same day: "The machine owner is the person we're protecting here, from untrusted code. If they intentionally weaken their gVisor setup, that is on them." The kernel check above still proves the `runsc` entry runs gVisor's kernel.

- **On a round's runner**, the install step writes the `runsc` entry itself, naming the binary it installed, with no arguments, and the containment check proves gVisor again in its own run.
- **On any other host**, a `runsc` entry that names a modified gVisor, which passes the kernel check and weakens the sandbox, belongs to that host's owner, who is inside the trust boundary: whoever can write `daemon.json` is root there. This is a known limit, below.

Inside a workspace's own commands, Melian does not ask which kernel answers: the base's image could lie about it.

## What a command sees

Each command runs in a container of its own, named `melian-ws-<random>`, with these flags:

- `--runtime=runsc`.
- `--rm`, so a container that exits on its own is removed.
- `--pull never`. The image comes from the base's `workspace.image`, which names it by digest alone. A missing image is named with the `docker pull` command that fetches it, as on macOS.
- `--network none`.
- `--user`, set to the reviewer's own uid and gid, so the copy's files stay the reviewer's and `WorkspaceTree` can remove them. When Melian runs as root, by the maintainer's answer "chown the copy", Melian first gives the copy to `nobody`, uid and gid 65534, with `lchown` on each entry, following no link, before any command has run in it, and every command runs as `65534:65534`. The walk covers every copy, not only the first: a copy `reset()` clones from the root-owned basis is walked before its first command, and every entry a `write()` creates, each parent directory it makes on the way included, is given to `nobody` before the next command. The walk gives away the copy and nothing above it. The copy sits inside the workspace's scratch directory, which `mkdtemp` makes root's at mode 0700, and which stays root's: Docker's daemon runs as root, so it still bind-mounts the copy, while no host process running as 65534, such as a daemon that drops to `nobody`, can reach the copy or a setuid file a command left in it. `Workspace.close()` removes that directory with the copy, as it does today. A crash leaves it, still root's at 0700, and the next open clears it by the owner key the record store's sweep already uses, never a second one: state-git's `Owner`, which the adapter's pull request moves to core so both packages reach it. The directory's name records the host name and pid namespace, hashed, and the pid, with no start time, by [the decision that a leftover's owner names its pid namespace](2026-11-16-leftover-owner-names-its-pid-namespace.md) and [the record store's sweep](2026-11-16-record-store-sweeps-what-a-killed-call-left.md). An open removes a leftover only when it names this host and namespace, its process no longer runs, and this process's user owns it. Where the namespace cannot be read, the directory is named by a UUID alone and no sweep removes it. The adapter's tests keep a leftover whose pid comes from another namespace. The adapter's tests show a command as 65534 writing the copy after a `reset()` and after a `write()`; as root, a `write()` of `new/dir/file` followed by a 65534 command that creates a sibling in `new/dir`; and, as root after the walk, a host process as 65534 failing to open a file in the copy while a command in the container still writes it. This narrows who can reach the copy, by the coordinator's choice of approach on 2026-12-20. The third answer, below, says why.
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
| `Volumes` | Docker makes a volume on the host's disk at each declared path, writable even under `--read-only`. 200 MiB written there landed under `/var/lib/docker/volumes`, outside every size limit. | Refuses the image, with the closed cause `image-volumes`. No flag removes a declared volume, and a tmpfs laid over it would hide the image's choice rather than refuse it. |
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

A field a later Docker adds is unknown to this table. The adapter's code lists these keys and the ones `docker run` ignores, which `docker image inspect` prints for every image, such as `AttachStdin` and `Tty`. It refuses an image whose `Config` holds any other key with a value that is not empty, with the closed cause `image-config-key`, so a new way to run something fails closed until the table names it.

A volume's path and a `Config` key are text the image's publisher wrote, and a publisher can put terminal escapes or bidirectional overrides in them. So the reason a refusal records, and that the run's record, the round's comment and any model prompt carry, is the closed cause alone, as [shared records carry no outside text](2026-11-16-shared-records-carry-no-outside-text.md). Only the local terminal and `melian doctor` name the volumes or the key, each through core's `visibleText`, which writes C0, C1, separator and bidirectional characters as `\uXXXX`. JSON quoting alone would not do: `JSON.stringify` leaves C1 controls such as U+009B and bidirectional overrides such as U+202E raw. The adapter's tests cover both in a volume path.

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

**Several workspaces at once.** The limits are per container. The adapter starts no more containers at once than the host's memory holds at 4 GiB each with 4 GiB left over: `floor((memory − 4 GiB) / 4 GiB)`, two on the round's 16 GB runner. A command that finds every slot taken waits for one, and waiting commands start in the order they asked, within one Melian process. The wait counts against the command's own deadline. A command whose deadline passes while it waits ends as a timed-out command ends: the lens sees the same timeout result, with no output, and the workspace stays under Docker. A full count is a wait, never unavailability and never a fallback, by the coordinator's choice of approach on 2026-12-20, so busy slots never move a run to the weaker sandbox. Only a host with less than 8 GiB holds no container at all, so the adapter is unavailable there and the reason says so; such a host fails closed rather than starting one container that eats the reserve. That count is one Melian process's: on a round's runner, one job runs one Melian, so the formula holds. Off the runner, several Melian processes each make the count for themselves, a known limit below. If the host's own out-of-memory killer still ends Melian or the daemon, the round fails and reads not reviewed. It fails closed.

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
6. It runs the containment check below, with both of its workspace profiles, Docker's and sandbox-runtime's.

Steps 1 to 5 install Docker on gVisor; step 6 proves it contained. The two fail differently, by the maintainer's answers of 2026-12-19, "838 install fallback" and "838 containment hard":

- If step 6, the containment check, fails under either profile, the step fails and the round ends unreviewed, for every head, as a failed containment step ends it today. A failed check changes nothing the adapter's choice reads, since `runsc` is installed and its kernel is gVisor's, so only ending the round keeps a workspace from opening in the configuration the check just failed.
- If any of steps 1 to 5 fails, the step does not fail the job. It hands the review an explicit `--workspace sandbox` with `--workspace-cause install-failed`, so the choice never reads a daemon entry the step left half written, and step 6 runs the sandbox-runtime profile alone, since no Docker workspace can open. A failure of that profile ends the round unreviewed. `--workspace sandbox` opens only for a trusted head, so a trusted head's review opens under sandbox-runtime and an untrusted head's opens nothing and ends unreviewed. The run records the fallback with the closed cause `install-failed`, and the round's comment shows it.

No step decides availability by itself: the step's output is the adapter it names and, when it falls back, the cause, and the review applies `--workspace` as it does on any host. `--workspace-cause` takes only a closed cause, today `install-failed` alone, and only beside an explicit `--workspace`. The review refuses to start, before any workspace opens, on a cause it does not know or a cause with no `--workspace`. A run opened under an explicit adapter with a cause records itself as a fallback with that cause, as a run that fell back by the host's answer does, so an outage of gVisor's pool shows on every round it touches. A run given `--workspace sandbox` alone records no fallback, since a reviewer chose it. The adapter's pull request tests both, and the refusal of an unknown cause, by the coordinator's choice of approach on 2026-12-20. The spike's installs took 9 to 19 seconds, from gVisor's apt repository.

That change to `.github/workflows/melian-round.yml` is a pull request of its own, after the adapter merges, since the maintainer reads a workflow change as a policy notice. A workflow change cannot run in an Actions round before it merges, and a `--ref` dispatch of its branch proves nothing: the round's gate refuses a run from any ref but the default branch, and the `melian-round` Environment admits `main` alone. So the install, pull and containment steps live in one script, and `check.yml`'s Docker job, below, runs that script on every pull request, with no secret and no login. `check.yml` runs from the pull request's own branch, so the round pull request proves its steps on the round's runner before it merges, and every later pull request proves them again.

## Containment on the runner

`scripts/round-probe-containment.mjs` gains two workspace profiles in the round pull request, one for each adapter a round's workspace can open under. A trusted head's workspace falls back to sandbox-runtime when Docker refuses at open, such as for a base image that declares a volume or a failed kernel check, so the round must have proved both before any step holds a login. The step runs both on every round whose install succeeded, and a failure of either ends the round unreviewed, by the maintainer's answer of 2026-12-20, "838 prove both". It runs the sandbox-runtime profile alone after a failed install, as the install section says.

Before any step holds a login, the check plants canaries under the round's login names:

- a file in the runner's home and in another directory under `/tmp`;
- a variable in its own environment, and a file that variable names;
- a key in its session keyring;
- a System V shared memory segment, as today's probe profile plants one.

### Docker's profile

It runs one probe through the real `DockerAdapter`, in the check's own image, pinned by digest. Melian writes the probe into the copy. Each rule has a positive control the probe must find, so a probe that failed to run, or an image that lacks a tool, fails the check rather than reading as "no canary found". The check fails unless every rule and every control holds:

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

### Sandbox-runtime's profile

It runs one probe through the real `SandboxAdapter`, under the policy a round's workspace gets: the runner's home denied, every path [the sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) lists denied, and the base's `workspace.read` directories opened, read from the base commit the gate approved through Melian's own policy reader. Melian writes the probe into the copy, from the same script as Docker's probe. The adapter is unavailable as root, as that decision rules, so the step runs the probe as the runner's own user. It keeps Docker's promises: the probe reaches no login, no token-shaped literal, and no network beyond its allowlist, which for a workspace is no host. The check fails unless every rule and every control holds:

| Rule | The probe must not find | Positive control the probe must find |
|---|---|---|
| Environment | anything in its own `/proc/self/environ` beyond what the adapter passes and the variables sandbox-runtime adds to reach its proxy; a canary in any `/proc/*/environ` it can read | the adapter's own `HOME` |
| Files | a canary at any path outside the copy and the opened directories, the runner's home included; its own write outside the copy and its scratch | the copy's own canary, and a file in an opened directory |
| Token-shaped literals | a literal of a login's shape in any file it can read outside the copy, by the same scan the probe profile runs over its public roots today | a literal of that shape planted in the copy |
| System V | the planted segment, by its key | a segment the probe makes itself |
| Network | a TCP connection or UDP datagram reaching a listener on any of the runner's addresses, `docker0`'s gateway and the registry mirror's included; DNS answering; a host through sandbox-runtime's proxy | `lo` up |
| Escalation | a Docker socket; `sudo` running; a capability in `/proc/self/status` | its own uid is the runner's |

The keyring is no rule of this profile. A command under sandbox-runtime reads the session keyring it inherits, as [issue #812](https://github.com/melian-agent/melian/issues/812) records, so the probe would find the keyring canary every time, and the check would end every round that could fall back. The profile still plants the canary and writes whether the probe read it to the step's log, as a notice, so the log shows the limit holds, but that result decides nothing. Known limits names it. The round job puts no login in a keyring: its logins are environment variables and files, which the rules above cover.

## The real-container tests are required

The adapter's real-container tests skip, with the reason on standard error, where Docker or `runsc` is absent. CI's Linux runners have Docker and no `runsc`, so there they would always skip, and nothing would require them. So the round pull request also changes `check.yml`: a Docker job on `blacksmith-4vcpu-ubuntu-2404`, the round's runner, runs the round's install, pull and containment script, then the suite with `MELIAN_WORKSPACE_DOCKER=1`, which makes the suite fail rather than skip, as `MELIAN_PROBE_SANDBOX=1` does for probes. Making that job required is the maintainer's, in the repository's settings. Until the round pull request merges, the adapter's pull request runs the suite in a cloud session, where Docker and `runsc` both run, and records the result in its report. `scripts/macos-tests.json` lists the suite's file under `allowed`, as it lists Apple's real tests.

## Nothing runs in the gap

The adapter's pull request merges before the round's. Between the two, a round does exactly what it does today. Today no review path opens a workspace: on `main`, only `Workspace.availability`, which `melian doctor` calls, opens one. The adapter's pull request adds no caller of a workspace in a review, and the round job passes no `--workspace`. [Issue #780](https://github.com/melian-agent/melian/issues/780), which first runs commands in a round, is blocked by the round pull request, through GitHub's "blocked by" relationship. That link orders the work; no code enforces it. If #780 landed first, a round would open a workspace on a runner with no `runsc`. The Docker adapter would be unavailable there, and its head is a writer's, so the workspace would open under sandbox-runtime, as "802 fallback" allows for a trusted head, and the run would record the fallback and its reason, which the round's comment shows. No untrusted head would run, since an untrusted head gets Docker on gVisor or nothing. The maintainer chose on 2026-12-16 to state this rather than enforce the order in code, by his answer "838 wording".

Once the round pull request merges, a round on Actions installs `runsc` and names no adapter unless an install step failed. Wherever Docker on gVisor is unavailable to a round, from a failed install step or from a refusal when a workspace opens, such as for an image that declares a volume, a trusted head falls back to sandbox-runtime and an untrusted head gets nothing, by the maintainer's answer of 2026-12-19, "838 install fallback", which replaces his answer of 2026-12-16, "838 unreviewed", and agrees with "only fallback for trusted head". A failed install reaches the review as `--workspace sandbox` with the cause `install-failed`, as the install section says. A failed containment check is not unavailability: it ends the round for every head, by "838 containment hard". It is one rule, by the head's trust, as for any open. The run records the fallback and its reason, and the round's comment shows them. A round's heads are writers' today, so an outage of gVisor's package pool moves rounds to sandbox-runtime, with the fallback shown, rather than stopping them. The fallback to sandbox-runtime also stays for a trusted head on a Linux machine where Docker on gVisor is unavailable before anything is installed, such as a developer's machine, by "802 fallback". A round on an untrusted head, which no round reviews today, would open only Docker on gVisor and otherwise end unreviewed.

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
| [#821](https://github.com/melian-agent/melian/issues/821) | unavailable as root | does not arise: as root, the copy goes to `nobody` and commands run as `65534:65534` |
| [#822](https://github.com/melian-agent/melian/issues/822) | npm's configuration found by hand | does not arise: no denial list is built |
| [#823](https://github.com/melian-agent/melian/issues/823) | names compared in lower case | does not arise |
| [#829](https://github.com/melian-agent/melian/issues/829) | opened directories checked once | does not arise |
| [#830](https://github.com/melian-agent/melian/issues/830) | credential locations listed by hand | does not arise |
| [#831](https://github.com/melian-agent/melian/issues/831) | hangs when npm's configuration names a FIFO | does not arise: the Docker adapter reads no npm configuration |
| [#832](https://github.com/melian-agent/melian/issues/832) | two test gaps | stays: the tests are sandbox-runtime's |
| [#800](https://github.com/melian-agent/melian/issues/800) | prepare's network | stays, below |

## What stays because the fallback stays

By the maintainer's "802 fallback" and his answer to the second question, a Linux workspace for a trusted head opens under sandbox-runtime where Docker on gVisor is unavailable. Every known limit [its decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) lists still holds there, and each issue above stays open for it, with a note that it binds only the fallback.

The keyring follow-up, #812, gates the shell reviewer running by default on a Linux host, as the maintainer ruled on 2026-12-15. By his answer to the first question, "gate per adapter, proved", the gate lifts only for a run whose workspace opened under Docker after the kernel check, in Melian's own pinned image, passed on that host for that open. A runtime named `runsc` lifts nothing by its name. Code decides the default at each open, from that open's adapter and kernel check, never from configuration, an earlier open or an earlier check. A run that opened under Docker and reopens under sandbox-runtime after a resume stops running the reviewer by default before any command runs under the fallback. Under sandbox-runtime, a fallback included, the reviewer runs only when asked until #812 lands. Tests prove that a run under sandbox-runtime, a run under a `runsc` entry that fails the check, and a run that opened under Docker and resumed under sandbox-runtime never default it on for that open.

## Known limits

- **Prepare's network, [issue #800](https://github.com/melian-agent/melian/issues/800).** A recipe with prepare commands opens no Docker workspace either, and says why. A Docker bridge network that reaches the internet also reaches the host, through `docker0`'s gateway, and on Blacksmith reaches the runner's registry mirror at `192.168.127.1`. The spike measured `--network none` alone. A network that reaches named hosts and not the host is #800's work, for both routes.
- **The daemon is root.** Whoever can talk to the Docker socket is root on that machine, so the route trusts the daemon, its `daemon.json` and the images it holds.
  - On a developer's machine, this route needs no access the user does not already have, and the kernel check refuses a `runsc` entry that is not gVisor. A modified gVisor binary passes it; that is the owner's own choice, and Melian cannot tell it from gVisor.
  - In a round, the job already runs `sudo`, so the socket adds nothing, and the containment check's Kernel rule proves gVisor.
  - The Blacksmith daemon pulls through a plain-HTTP mirror. A digest checks what arrives, which is why the image is named by digest alone.
- **gVisor's coverage.** gVisor implements most of Linux's system calls, not all. A command that needs one it lacks fails in the workspace and would pass on the host. The spike ran `npm ci`, `git status` and `tsc`, and timed no whole test suite. gVisor cost about 1.1 to 1.7 times on `npm ci`, and up to about two times on starting Node.
- **The process limit is the sandbox's.** A command does not get the number the flag names, as Limits says.
- **One runtime.** Podman, and Docker under `runc` alone, are not routes. A host with only those opens a trusted head's workspace under sandbox-runtime and an untrusted head's not at all.
- **Several Melian processes on one host.** Each process counts its own containers against the host's memory, so two reviews at once on one machine can use up the 4 GiB reserve, and the out-of-memory killer can end both. A round's runner runs one Melian, so this binds only off the runner. [Issue #840](https://github.com/melian-agent/melian/issues/840) counts containers across the host.
- **The seccomp profile is the daemon's.** The adapter passes no profile of its own, so a command runs under whatever default the host's daemon sets, and the key names only what `docker info` reports. For a custom profile that is the file's path, not its content: a profile edited in place, with the daemon restarted, keys as before. On a round's runner the install step writes no profile, so the default is Docker's own.
- **The daemon's configuration is the machine's owner's.** A `runsc` entry's runtime arguments, or the configuration file a shim entry's options name, can weaken gVisor, and nothing refuses or keys them, by the maintainer's answer of 2026-12-19, "838 drop arguments refusal". Its seccomp profile is keyed by its path, its default ulimits are outside the key, and its resolver file's name reaches the container in Docker's comment line; on a round's runner, Melian's install step is the configuration's only writer. The maintainer read these on 2026-12-16: "838 list read".
- **The keyring under the fallback, [issue #812](https://github.com/melian-agent/melian/issues/812).** The containment check's sandbox-runtime profile cannot close it. A trusted head's workspace that falls back reads the runner's session keyring, and a key another process on the runner added there is readable to the head's commands. The round job adds none. The shell reviewer runs by default only after Docker's kernel check, as What stays because the fallback stays says, so a fallback run never runs it unasked.
- **One uid for every root workspace.** When Melian runs as root, every workspace, in every root Melian process on the host, runs its commands as 65534. Each copy's parent is root's at 0700, so one workspace's commands still reach no other's copy, and no host process as 65534 reaches any. A host process that is root reaches them all, as it reaches anything.
- **No deadline inside the container.** As on macOS, a container outlives a Melian that dies mid-command.

## Keys

A workspace adapter's `kind` names it and its version. For Docker it names, from what the host answers at each open:

- `docker`, and the client's and the server's versions, from `docker version`;
- the daemon's platform, its operating system and architecture, from `docker info`;
- the `runsc` entry's path, from `docker info`. Its runtime arguments and configuration file are the owner's, outside the key, as the limit on the daemon's configuration says;
- the daemon's seccomp profile, as `docker info` reports it in `SecurityOptions`. Checked by a run: it reads `name=seccomp,profile=builtin` by default, `profile=unconfined` when `daemon.json` sets `"seccomp-profile": "unconfined"`, and the file's path when it names a custom profile. `runsc` applies that profile inside the sandbox, so it changes which system calls a command may make: under the custom profile, `mkdir` was refused. A daemon with another default gives another key;
- the uid and gid every command runs as, which `--user` names. Two reviewers on one host run as different ids, and a command's `id`, its file modes and what it may write in the copy change with them;
- `runsc`'s release, from `runsc --version` run at that path. Docker reports no release of its own, so the binary is the authority.

For example: `docker client 29.9.3 server 29.9.3 linux/amd64 runsc /usr/local/bin/runsc release-20261207.4 seccomp builtin user 1000:1000`, or `user 65534:65534` when Melian runs as root.

The full `kind` is a local key. It holds an absolute path, a custom seccomp profile's path and the versions tools printed, all the host's text, so it never leaves the reviewing host, as [shared records carry no outside text](2026-11-16-shared-records-carry-no-outside-text.md). Where the `kind` reaches a shared record or the round's comment, Melian carries instead a closed adapter code, `docker-gvisor` or `sandbox-runtime`, and release fields it validates against a closed pattern: Docker's server version as dotted digits, and `runsc`'s release as `release-` and dotted digits. A value that does not match records as `unrecognised`, as a telemetry stage's unknown reasoning level does.

The keys below also hold the image ID Docker resolved for the recipe's digest, the digest of the image's configuration. A recipe may name an image index, which names one image per platform, so the digest alone would key an amd64 run and an arm64 run as one.

The kind leaves out, each for its reason:

- the opened directories, which Docker ignores;
- the daemon's other settings, such as its storage driver and registry mirror: a command sees the image the image ID names, under the flags above, whatever they are;
- the kernel check's result: an open's `kind` is made only after its check passes, so no open's key holds a failure. The lens request's `kind` is made before the run, so it is the adapter that the review's own run of those checks chose, below, and a failed check shows there as sandbox-runtime's kind for a trusted head, never as a field;
- the hostname and resolver, which the flags above fix, apart from the comment line naming the host's resolver file: a command that reads that comment is reading Docker's note, and two hosts that differ only there give the same evidence for any lens's question.

Two keys hold the kind, so nothing prepared, and nothing a lens observed by running commands, under one adapter is reused under the other. An untrusted head opens only under Docker, so a result made for a trusted head under sandbox-runtime is never reused for an untrusted one:

- **The kept prepare result** already holds the adapter and its version. Prepare cannot run under Docker until #800, so no result is kept under the Docker kind yet. The adapter's pull request changes [the identity guideline](../guidelines/identity.md)'s row to read, in its "decides" column, unchanged, and in its key: "The key holds the image by digest, the prepare commands in order, the image ID Docker resolved, the adapter's `kind`, which for Docker names the client's and server's versions, the platform, `runsc`'s path and release, the daemon's seccomp profile, and the uid and gid commands run as, the build, …", with a test that the same request under the two kinds keeps two results.
- **The lens request**, for a run whose evidence came from a workspace's commands, by the maintainer's answer of 2026-12-20, "838 key the environment" ([recorded here](https://github.com/melian-agent/melian/pull/838#issuecomment-7872287293)). What such a lens observed depends on where its commands ran: on a developer's machine with no Docker, a probing lens runs the tests on the host's Node 22, and the same commit on the runner runs them on the image's Node 26, so a finding one saw the other would not. Its request holds the `kind` of the adapter the review chose for that head before the run starts, as a probing run's request holds `probingHost`. The review chooses by running the checks an open runs: the four conditions, the kernel check in Melian's image, the image's configuration and whether the host's memory holds a container at all, 8 GiB or more. It counts no running container, since a full count only makes a command wait. A pre-run question that runs nothing would name Docker on a host where an open-time check then fails, and every review there would rerun the lens. Each open still runs its own checks, as "for that open" requires. A run stands only while every open it recorded has its request's `kind`. A run whose open differs, because the host changed between the choice and the open, or because it resumed under another adapter, is refused as a stand condition, the way a run whose request differs is, so a result mixed from two places never stands for either, and the next review runs it again. A lens not offered the workspace tool never sees the sandbox, and its request holds no `kind`, so it is reused whatever the sandbox. This replaces the coordinator's first approach, a request holding the `kind` of every open its run made: a review builds the request before the run, so it cannot hold what a resumed run does later, and rewriting a stored key after the fact would orphan or wrongly match it, as [the identity guideline](../guidelines/identity.md) warns. The coordinator chose the stand condition on 2026-12-20 as an approach, not a ruling. No lens runs commands in a workspace until [issue #780](https://github.com/melian-agent/melian/issues/780), so #780 adds the field and changes that row, with three tests: a run under one kind does not stand for another, a run whose opens differ from its request's kind does not stand, and a lens not offered the workspace tool is reused across kinds. The adapter's pull request gives #780 the `kind` to key.

The record of a run that used a workspace names the adapter it opened under, by its closed code and validated release fields, and a fallback's reason, as a closed code naming why Docker on gVisor was unavailable, such as a failed condition, a failed kernel check, `install-failed`, `image-volumes` or `image-config-key`, so a reader of a verdict can tell a Docker run from a sandbox-runtime one. That record, and the line in the round's comment, land with #780.

## Size

The spike estimated 120 to 150 changed source lines for the adapter. The design above adds the `--workspace` option, the choice in `melian doctor`, real-container tests, the two containment profiles, the CI job and these documents. The fix passes after the first reviews added the kernel check at each open, the reading of the image's configuration, the memory reserve and the fuller kind, and the maintainer's answers add the fallback's record and the root walk. That puts the whole at about 1,100 to 1,250 changed lines. Two pull requests keep each one reviewable:

1. **The adapter.** The shared `ContainerCommand`, `DockerAdapter`, the choice and `--workspace`, `melian doctor`, the kernel check, the image's configuration, and the tests, which skip with the reason where Docker or `runsc` is absent. About 860 lines, with the walk that gives a root Melian's copy to `nobody`.
2. **The round.** The two containment profiles, the round workflow's install and pull, and `check.yml`'s required job. This is the workflow pull request the issue asks for, after the first has merged. About 380 lines.

## The maintainer's answers

He answered the three questions on 2026-12-16, as quoted above. The sections above hold each answer. What each question asked, and why, stays here.

He answered three more on 2026-12-19, in the coordinator's session, which a round on d087d126a raised. The coordinator recorded them [on this pull request](https://github.com/melian-agent/melian/pull/838#issuecomment-7861373459). The sections above hold each answer:

- A `runsc` entry's arguments, or the file it is configured through, are the owner's: "The machine owner is the person we're protecting here, from untrusted code. If they intentionally weaken their gVisor setup, that is on them."
- A refusal at open time in a round: "only fallback for trusted head". He then made it the one rule for a failed install too, "838 install fallback", kept a failed containment check a hard gate for every head, "838 containment hard" ([recorded here](https://github.com/melian-agent/melian/pull/838#issuecomment-7863627174)), and dropped the refusal of runtime arguments, "838 drop arguments refusal"; the coordinator recorded both [on this pull request](https://github.com/melian-agent/melian/pull/838#issuecomment-7861666198).
- A run resumed after a crash: "resume any". Its reuse then follows "838 key the environment", given on 2026-12-20: a lens offered the workspace tool keys the `kind` the host answers before the run, a run whose opens differ from it does not stand, and a lens not offered the tool keys none, as Keys says.
- A round that can fall back to sandbox-runtime: "838 prove both", given on 2026-12-20. The containment check proves both workspace profiles before any login, and a failure of either ends the round, as Containment on the runner says.

**1. Does the keyring gate of [issue #812](https://github.com/melian-agent/melian/issues/812) bind only where a sandbox-runtime workspace would open?** He had ruled on 2026-12-15 that the keyring's follow-up gates the shell reviewer running by default on a Linux host. Under Docker on gVisor, a command reaches no host keyring, as the table above records by a run. He answered "gate per adapter, proved": the gate lifts only where the kernel check has passed on that host, as What stays because the fallback stays says.

**2. May a Linux workspace open under sandbox-runtime?** [The sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) records his ruling for the Actions round: "don't wait for C allow action rounds to run with the reviewer as soon as we have b", where b was sandbox-runtime. "docker route" made Docker on gVisor the route for an Actions round, failing closed. He answered "fallback is fine when --trust head is on, otherwise enforce secure", which neither option offered, and then that a contributor's untrusted pull request gets "only the most secure configuration": a trusted head may fall back, as Which adapter says.

The allowance for Actions rounds stands, since a round's heads are writers'.

**3. What does a command run as when Melian runs as root?** [The sandbox-runtime decision](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md) records his ruling "root 1": the sandbox-runtime adapter is unavailable as root, because a command there would read any file root may outside the denials, such as `/etc/shadow`. That stays for sandbox-runtime.

Melian runs as root in every cloud session, in many CI containers, and whenever a developer runs it with `sudo`. As root, Melian writes the copy, so its files are root's. Checked by a run: a command as `1000:1000` could not write that copy at all, and a command as `0:0`, with every capability dropped, under `runsc`, created a file owned by root with the setuid bit set, `-rwsr-xr-x root`, in the copy, and the host saw it so. A setuid-root file is a program any user who can reach it runs as root. He answered "chown the copy": Melian gives the copy to `nobody` and runs every command as `65534:65534`, so a command leaves no root-owned file on the host's disk. 65534 rather than 1000, since on most machines uid 1000 is a real person, and the files would be theirs. The walk needs no link resolution: `lchown` changes the link itself, and no command has run to race it. It is new code that guards trust, so the adapter's pull request owes its mutation proof.
