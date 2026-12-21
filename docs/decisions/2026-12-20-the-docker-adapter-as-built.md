# The Docker adapter as built

Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), the kernel check's image, the third availability condition, the platform in its Keys section, the process limit's measurement, when the kernel check runs, where the kernel check's directory lives, what a refusal carries, the CPU bound, and the bounds Docker must enforce

Status: active. The maintainer answered its open questions on 2026-12-21, in the coordinator's session, as each section below says. The rest records what [issue #836](https://github.com/melian-agent/melian/issues/836) built and measured. Its pull request adds `DockerAdapter` in `packages/pipeline/src/docker-workspace.ts`, and nothing chooses it until [issue #879](https://github.com/melian-agent/melian/issues/879) adds the choice between Docker and sandbox-runtime, `--workspace` and `melian doctor`'s line.

## The kernel check's image

The decision says the check runs "in an image of Melian's own, named by digest in Melian's source". The adapter names `busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028`, busybox 1.37.0, in `dockerSettings.checkImage`, and nowhere else. Its `Config` holds only `Cmd` and `Env`, which the image table already handles.

The maintainer chose the pinned public image on 2026-12-21, in the coordinator's session: "836 pinned public image". The digest decides what runs, since the adapter runs it with `--pull never`. Docker Hub can delete the image. A host that lacks it then cannot pull it, and every Docker workspace refuses with `check-image-missing` until the constant moves.

## Docker Engine, as a guard and not a trust check

The third condition says `docker version` names Docker Engine as the server. The adapter reads it as a component of the server whose `Name` is exactly `Engine`, which is how Docker names its daemon, where Podman names `Podman Engine`. The daemon writes that string, so it guards against a Podman shim installed at `/usr/bin/docker` by mistake. It is not a trust check: a daemon that lies passes it. The kernel check, which runs a container and reads its kernel, is what proves gVisor.

The adapter fails closed on any shape it does not recognise: text that is not JSON, no client or server object, no `Components` list, no component named `Engine`, or a client version, server version, operating system or architecture that is not 1 to 64 printable ASCII characters with no space. Each reads as `not-docker-engine`. A `docker info` answer with no numeric `MemTotal`, or with security options that are not a list of strings, reads as `daemon-unanswered`.

## The platform

The Keys section names the daemon's platform "from `docker info`". The adapter takes it from `docker version`'s `Server.Os` and `Server.Arch`, which name the architecture as Go does, `amd64`, as the decision's own example `linux/amd64` writes it. `docker info`'s `Architecture` names the same machine `x86_64`.

## The process limit, measured

The decision bounds a container at 1,280 host tasks and says a command gets about 45% of them. Measured on 2026-12-20 under runsc release-20261214.0, Docker 29.9.3 and cgroup v1: each process in the sandbox cost the host about two pids. At 1,273 host pids the command ran 605 processes. Past the limit, the sandbox failed as a whole: no fork failed inside it, and the container exited with code 2. So a command that forks past the limit loses its run, not one process. The real suite holds a command to at least 512 processes at the limit, and holds one that asks for 1,500 to a non-zero exit.

A caller cannot tell that ending from a command that exits 2 itself. The adapter returns exit code 2 and no signal for both. A check that reads the code reports the command's own failure, and a head can fork past the limit to make its run read as an ordinary exit 2. Docker records the two the same way: `docker inspect` gives `Status` `exited`, `ExitCode` 2, `OOMKilled` false and an empty `Error`; the `die` event carries `exitCode` 2 and nothing else; and containerd logs the same shim lines for both. Run on 2026-12-20 under the versions above, with a container held to 64 pids beside one that ran `exit 2`. So the adapter gives this ending no cause of its own: it would have to guess from the command's output, which the head writes. This is a named limit. A check that must not mistake one for the other bounds its own processes, below the limit, or treats an exit of 2 as unproven.

## The memory limit, measured

The real suite brackets the memory bound and does not hit it to the byte, since the shell and gVisor's own pages count against it. Three processes holding 1,250 MiB each ran. Three holding 1,450 MiB each ended with code 137. The exact values, 4 GiB of memory, no swap past it and four CPUs, are read from the container's cgroup on the host.

## When the kernel check runs

The decision proves gVisor "each time a workspace opens, before the workspace's first command". The first build ran the check inside the first command, in that command's slot and under its deadline. A check that took 50 seconds left a 60-second command ten. The adapter now runs it in `refusal()`, at open, after both images pass, by the coordinator's choice of approach on 2026-12-20. It takes a slot of its own and waits for it as a command does. The decision makes "a full count ... a wait, never unavailability and never a fallback", so a busy host never moves a trusted head to the weaker sandbox. The decision counts that wait "against the deadline of the command it precedes". At open the check precedes no command, so no deadline bounds it. Its bound of 60 seconds starts once the slot is granted. So an open can wait as long as the longest running command. Behind a container that outlived every kill it waits for good, which [issue #880](https://github.com/melian-agent/melian/issues/880) takes up. A failed check refuses the open with a closed cause, `kernel-check-failed`, `kernel-not-gvisor` or `kernel-keys`, so no command starts and a trusted head can fall back. A check whose container outlives every kill keeps its slot and its scratch directory, as a command's container does, since it may still run.

The decision also reads the image's `Config` before each command, and the adapter still does. That read is one client call, bounded by its own 30 seconds. It counts against the command's deadline. Ending a command does not wait for it, or for a root Melian's walk of the copy, and a command ended during either starts nothing. Every command in a copy shares the copy's one walk, so no command starts while a walk an ended command began still runs. An image removed since the open refuses the command with `image-missing`, naming the `docker pull` that fetches it.

## Where the kernel check's directory lives

The check mounts a directory at `/work`, as a command does. When Melian runs as root, the copy's parent is root's at 0700, so no host process running as 65534 can reach what root later removes. The check's directory now has the same: `mkdtemp` makes a parent root keeps at 0700, and only a `work` directory inside it goes to 65534 and is mounted. Root removes the parent once the check's container has ended. The first build made the directory straight in the shared temporary directory and gave it to 65534, so a host process running as nobody could swap a child for a link while root removed it.

## What a refusal carries

The decision says that what a refusal records, and the run's record, the round's comment and any prompt carry, "is the closed cause alone". So a refusal's `reason` is its cause's one sentence, from a table the type of `reason` is drawn from, and the compiler refuses any other text there. A sentence may name Melian's kernel-check image, a constant, but never the recipe's image. Values go in `detail`: the recipe's image, the paths Melian looked at, the host's memory, and the check's timeout or exit code. So does text a tool wrote: the daemon's error, the runsc path or runtime type it reported, a failed check's message and the kernel the check read. `detail` is escaped, and serves the local terminal and `melian doctor` alone. A command that never started carries its refusal's `reason` and cause, never its `detail`.

A failed `docker image inspect` reads as a missing image only where Docker says "No such image". A call that timed out, or a daemon that refused, reads as `daemon-unanswered`, so no record sends the reader to pull an image the host already holds. A command can fail before its container exists: in the walk of its copy, in the inspection of its image, or in starting the client. It then rejects as `WorkspaceError` `unavailable`, which the workspace's contract names a command that never started.

Tool text has one door, `toolText` in `packages/pipeline/src/workspace-files.ts`, which escapes it with `visibleText`. Its type is the only one `detail` and a `WorkspaceError`'s `tool` part accept. The coordinator asked for this on 2026-12-21, in this pull request's lane, after two rounds in a row found an instance of unescaped tool text. One limit remains: a `WorkspaceError`'s `message` is still a plain string, which about 55 call sites across five adapters build, so a template there can still carry raw text. [Issue #890](https://github.com/melian-agent/melian/issues/890) closes it.

## The bounds Docker must enforce

Docker drops `--memory`, `--memory-swap` or `--pids-limit` with a warning when the host's kernel cannot account for it, and still runs the container. `docker info` reports each as `MemoryLimit`, `SwapLimit` and `PidsLimit`. The adapter opens nothing, with the cause `limits-unenforced`, where one is false, by the coordinator's choice of approach on 2026-12-20. It fails closed on a shape it does not read: a flag that is not `true` or `false`, or an `NCPU` that is not a whole number of at least one, reads as `daemon-unanswered`.

The adapter reads these flags once, in `find`, as it reads the runtime, the seccomp profile and the versions. A held adapter therefore does not see a daemon its owner restarted with accounting off. This is a named limit. The maintainer ruled on 2026-12-19, in the coordinator's session, for the daemon's gVisor configuration: "If they intentionally weaken their gVisor setup, that is on them." [The decision](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md) records that ruling under "838 drop arguments refusal". On 2026-12-21, in the coordinator's session, he extended it to accounting: "878 accounting on owner". The kernel check still runs at each open, so the runtime is proved again each time; the accounting flags are not read again.

## The CPU bound

The decision bounds a container at 4 CPUs. Docker refuses `--cpus` above the host's count before any container exists: on a 4-CPU host, `--cpus 64` exited 125 with "range of CPUs is from 0.01 to 4.00". So on a host with two CPUs the first build opened, then failed every command's kernel check, and a trusted head never fell back. The adapter now gives each container the host's CPUs up to four, `min(4, NCPU)` from `docker info`. Its `kind` names the share as `cpus N`, so a run on a 2-CPU host keys apart from one on an 8-CPU host. The maintainer chose this cap on 2026-12-21, in the coordinator's session: "878 cap cpus". No host is refused for its count of CPUs; the memory condition still refuses one with less than 8 GiB. A container on a host with four CPUs or fewer may take every one of them, so a busy command slows the host's other work, Melian included, until its deadline ends it.

## A container that outlives a crashed Melian

Nothing ends it. Melian bounds a command's time by killing its container by name, from the Melian process. When that process dies, by a crash, a `kill -9` or a lost machine, no one sends the kill. `--rm` removes the container only once it exits by itself, so a command that never exits runs until a person stops it. Its memory, processes and CPUs stay bounded by its flags, and it still has no network; only its time is unbounded. The decision names this as "No deadline inside the container". Each container's name starts `melian-ws-`, so `docker ps --filter name=melian-ws-` finds what a crash left. [Issue #880](https://github.com/melian-agent/melian/issues/880) asks for a bound that does not depend on Melian's process, and for counting slots across Melian processes.
