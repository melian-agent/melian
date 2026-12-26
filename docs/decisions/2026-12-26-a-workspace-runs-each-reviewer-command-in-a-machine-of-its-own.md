# TRUST-23. A workspace runs each reviewer command in a machine of its own

A workspace is a writable copy of the head's tree in which a reviewer may run commands. Everything reaches it through one port, and an adapter behind the port decides where commands run.

**Who may open one.** A workspace opens only for a head allowed to run code: one the reviewer vouched for, or a writer's with `trust.writers` not false. Any other head is refused before an adapter is asked.

**On macOS,** each command runs in its own Linux machine from Apple's `container`, which Melian kills by name. It runs as an unprivileged user with a read-only root, `HOME=/tmp`, 512 processes, 4 GiB and 4 CPUs, and `--network none`.

**Prepare** is the step that installs dependencies. Its commands and the image come only from the base's root `melian.yaml`. It alone gets a network, a fresh `melian-prepare-<random>` one. The network is made after the trust check, and only when no kept result fits. It is deleted when prepare ends, unless Melian cannot confirm that the machine stopped. Then it stays, and `melian doctor` names it. If the delete fails, the workspace does not open. So prepare on macOS can reach the host, and `melian doctor` warns of it.

**Between commands.** The copy is kept for the whole conversation, and the reviewer has a tool that puts it back as it was. The record says of each command whether it was the first in a clean copy. That comes from Melian's own actions, never from inside the copy. The verifier need not run a cited command again. A result's key names the host's opened directories, and not the host's programs.

**Named limits.** If Melian dies on macOS, its machine runs on, and one in prepare keeps the host in reach. The maintainer accepted that on 2026-12-13 until [issue #788](https://github.com/melian-agent/melian/issues/788) shipped. That issue has closed, but only under Docker does the next Melian stop what a dead one left ([TRUST-26](2026-12-26-the-docker-adapter-what-it-requires-bounds-and-refuses.md)). A kept prepare result is reused whenever its key matches, though prepare can fetch and read the clock (accepted 2026-12-26). A command that keeps writing to a file it has deleted is not counted against the size limit. It ends once the disk has only 2 GiB free, and the space then comes back (accepted 2026-12-26).

**What Melian itself writes.** Before Melian writes a head or a copy, it works out the size. It refuses one larger than the workspace may hold, 8 GiB unless the caller names another size, and one that would leave the disk less than 2 GiB free.

Why: Planted text can steer a command a model writes, and sandbox-runtime on macOS leaked other processes' environments.

Decided: maintainer 2026-12-12 ([issue #652](https://github.com/melian-agent/melian/issues/652): "shell reviewer, design it", "container on Mac."; the copy kept between commands, "flag yes", "ignore host programs, beyond the allowlisted dirs") and 2026-12-13 (prepare may reach the host; "accept as is" for install scripts), and 2026-12-26 (cs) (the kept result accepted; a head larger than the disk to be fixed; "920 leave it" for a deleted file, which changed his answer earlier that day; "880 next run stops it"); nine rules coordinator, limits and how a head is sized builder

State: built (`container-workspace.ts`); no review opens a workspace until [issue #780](https://github.com/melian-agent/melian/issues/780)

Serves: [promise 17, 23](../promises.md).
