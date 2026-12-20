# The Docker adapter as built

Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), the kernel check's image, the third availability condition, the platform in its Keys section, and the process limit's measurement

Status: the kernel check's image awaits the maintainer's answer. He has the choice between a pinned public image and one Melian publishes. Until he answers, the coordinator chose, as an approach, on 2026-12-20, to build on busybox named by digest and keep it in one constant. Every other clause records what [issue #836](https://github.com/melian-agent/melian/issues/836)'s first pull request built and measured. That pull request adds `DockerAdapter` in `packages/pipeline/src/docker-workspace.ts`, and nothing chooses it until the second.

## The kernel check's image

The decision says the check runs "in an image of Melian's own, named by digest in Melian's source". The adapter names `busybox@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028`, busybox 1.37.0, in `dockerSettings.checkImage`, and nowhere else. Its `Config` holds only `Cmd` and `Env`, which the image table already handles.

The maintainer has two options:

- **A pinned public image, as built.** It costs nothing to keep. Docker Hub can delete it, so a host that lacks it then cannot pull it, and every Docker workspace refuses with `check-image-missing` until the constant moves.
- **An image Melian publishes.** Melian then controls whether it stays available, and can add the tools the round's containment check needs to the same image. It costs a registry and a publishing step that someone keeps up.

Either way the digest decides what runs, since the adapter runs it with `--pull never`. A change of answer moves one constant and the round workflow's pull.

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
