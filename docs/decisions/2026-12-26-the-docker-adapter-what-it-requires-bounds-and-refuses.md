# TRUST-26. The Docker adapter: what it requires, bounds and refuses

**It is available only when all of these hold:**

- the client is at `/usr/bin/docker` or `/usr/local/bin/docker`, and the daemon answers;
- `docker version` lists a server component named exactly `Engine`. This guards against Podman and is not a trust check;
- `docker info` lists a `runsc` runtime with an absolute `path`. `runsc` is gVisor's program;
- Docker can enforce the memory, swap and process limits (`limits-unenforced` if not);
- the host has at least 8 GiB.

**`runsc`.** `RunscRuntime.find` runs `<path> --version` with the path exactly as the daemon spelt it and an empty environment. It never looks `runsc` up on `PATH`. It takes a release of 1 to 128 printable ASCII characters, within 64 KiB a stream and 30 s.

**Kernel check.** At each open, once both images pass, a container from Melian's own image must show gVisor's kernel and no `/proc/keys`. That image is busybox, pinned by digest. The check waits for a free slot with no deadline, then has 60 s.

**Each command** gets its own container:

- `--runtime=runsc --network none --cap-drop ALL --read-only`, with no new privileges, no log driver, no health check and no entrypoint;
- 1,280 host process IDs, 4 GiB with no swap, `min(4, NCPU)` CPUs and a 1 GiB `/tmp`;
- only the workspace's copy mounted.

It runs as the reviewer's own user. When Melian runs as root, it gives the copy to user 65534 and runs the command as that user, under a parent directory root keeps at mode 0700.

The recipe names its image by digest, and Melian never pulls it. An image that declares a volume or an unknown `Config` key is refused. Melian's Docker client runs with an empty environment and an empty configuration folder. So no proxy login, context or plugin of the user's reaches a container.

**The key.** The adapter's full name joins the key of any result made in it. It holds Docker's client and server versions, the platform, `runsc`'s path and release, the seccomp profile as `docker info` names it, the CPU share, and the user the commands run as. The owner's other `runsc` settings stay out.

**Text.** A refusal's `reason` is a fixed sentence for its cause. Tool text and values go only in `detail`, for the local terminal and doctor, escaped through `toolText`. Neither holds a word an image's publisher wrote: `detail` counts an image's volumes and unknown keys. `melian doctor` prints nothing the image printed, since a coding agent reads doctor's output. The adapter's full name holds host paths and stays on the host. Shared records carry only `docker-gvisor` or `sandbox-runtime`, with releases checked against a fixed pattern.

**What a dead run left.** If Melian dies, its container runs on. The next Melian of that user to open a workspace under Docker removes it, by the ID Docker gives and never by its name. It does so only when the container's label names a process of this host that is gone. Then it removes that run's folders. It leaves what it cannot tell or end, and that fails no open.

**Named limits.** A command that forks past its limit exits 2, which nothing can tell from its own exit 2. If none opens under Docker again, a dead run's container stays. A weakened `daemon.json`, or accounting turned off later, is the machine owner's choice. A `WorkspaceError`'s message is still a plain string ([issue #890](https://github.com/melian-agent/melian/issues/890)). A recipe with prepare commands is refused until [issue #800](https://github.com/melian-agent/melian/issues/800), which adds the image ID to the key.

Why: Docker accepts a bare `runsc` and looks it up on its own `PATH`, so Melian could have run another binary, as root.

Decided: maintainer 2026-12-19 ("838 drop arguments refusal": "If they intentionally weaken their gVisor setup, that is on them."), 2026-12-20 (such findings are settled in code), 2026-12-21 ("836 pinned public image", "878 cap cpus", "878 accounting on owner", "869 output limit named"), 2026-12-26 ("880 next run stops it"), all (cs); the check at open, `limits-unenforced`, the deferred image ID, removing a dead run's folders and doctor's silence on an image's words (both 2026-12-25) coordinator; rest builder

State: built (`docker-workspace.ts`, `docker-runsc.ts`, `workspace-sweep.ts`); only `melian doctor` opens it until [issue #780](https://github.com/melian-agent/melian/issues/780)

Serves: [promise 13, 17, 23](../promises.md).
