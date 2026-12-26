# The next workspace clears what a dead run left, and refuses a head the disk cannot hold

Amends: [TRUST-23](2026-12-26-a-workspace-runs-each-reviewer-command-in-a-machine-of-its-own.md), what it holds of [A workspace runs commands in a machine of its own](../decisions-archive/2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md): what a crash leaves on Linux, and the two disk gaps it left for the maintainer
Amends: [TRUST-24](2026-12-26-a-linux-workspace-opens-under-docker-on-proved-gvisor.md), what it holds of [A Linux workspace runs commands in Docker on gVisor](../decisions-archive/2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md): its limits "No deadline inside the container" and "A crash leaves the scratch", and the flags of a container
Amends: [TRUST-26](2026-12-26-the-docker-adapter-what-it-requires-bounds-and-refuses.md), what it holds of [The Docker adapter as built](../decisions-archive/2026-12-20-the-docker-adapter-as-built.md): what ends a container that outlives a crashed Melian
Amends: [STORAGE-18](2026-12-26-the-record-store-sweeps-only-what-is-dead-and-its-own.md), what it holds of [The record store sweeps what a killed call left](../decisions-archive/2026-11-16-record-store-sweeps-what-a-killed-call-left.md): a process with that pid that is only a zombie
Amends: [STORAGE-18](2026-12-26-the-record-store-sweeps-only-what-is-dead-and-its-own.md), what it holds of [A leftover's owner names its pid namespace](../decisions-archive/2026-11-16-leftover-owner-names-its-pid-namespace.md): its row on a leftover whose pid is listed, where that process is only a zombie

Status: active. It serves promise 23 of [what Melian promises](../promises.md), that Melian touches nothing on your machine but its own, and in stopping a container promise 17 too. The maintainer's rulings below were given on 26 December 2026, his time, in the coordinator's session:

- On a container whose Melian is gone, for [issue #880](https://github.com/melian-agent/melian/issues/880): the next Melian that opens a container stops it, checked by identity and never by name alone. The coordinator [recorded it](https://github.com/melian-agent/melian/issues/880#issuecomment-8072500610) from his answer "all as recommended".
- On a deleted file a command still writes, for [issue #920](https://github.com/melian-agent/melian/issues/920): "920 leave it".

The rest is a builder's or the coordinator's choice, and says which.

## The problem

A crash or a `kill -9` leaves no one to end a workspace's container, so its command runs until a person stops it. Its folder, up to 8 GiB, stays on the disk. And a head was written to the disk before any limit applied: a repository of 192 KB can name one 1 MiB file 20,000 times and expand to 19.5 GiB.

## Why no one limit on the machine

[Issue #788](https://github.com/melian-agent/melian/issues/788) asked for a limit the machine itself enforces. Measured on Docker 29.9.3 with gVisor, on Linux:

- `--storage-opt size=50m` was taken in silence, and 100 MiB were written.
- A disk image as a volume was refused with "block device required". A loop device needs root.
- A volume in memory emptied between two commands.
- Docker has no limit on how long a container lives.

So Melian keeps its limits outside the machine, and clears up after itself.

## The sweep

Each time a workspace opens, `sweepWorkspaces` ends and removes what a dead run left:

- **A folder is named for its owner:** the host, the process number and eight random digits, by core's `Owner`, which the state store already used with a whole UUID. The short form leaves a command room for a socket's path under `TMPDIR`. A container carries such a name in its label `melian.owner`, and its user in `melian.user`. A process decides once whether it can name itself, so a folder never names an owner that its container does not.
- **Every folder counts:** the workspace's own, the one of Docker's kernel check, a Docker client's settings, npm's, and the copy a run was making of a kept prepare result. A head's temporary repository sits inside the workspace's folder.
- **A thing is a dead run's** when its name parses as an owner on this host and in this process namespace, and the process table lists no such process, or only its zombie. In a container whose first process reaps no child, a killed Melian stays a zombie for good. The record store tells its own leftovers by the same check, so there too a zombie counts as gone. The listing is read before the table, so a run that starts later is never judged.
- **Containers go first,** each by the ID Docker gives and never by its name. Anyone who starts a container writes its labels, so Docker prints each one as JSON: a line break in a label printed as it stood read as another container, which the sweep then removed. Docker removes it as it ends it. Then the folders go. A folder stays when any container of its owner may still run, or when Docker did not answer. The coordinator chose on 2026-12-25 that the folder goes too: the maintainer had turned that down on 2026-12-20, since a container could still write it, and ending the container first answers that.
- **sandbox-runtime needs no listing.** bubblewrap ends its command when the Melian that started it dies. A test kills Melian and shows it. So those folders carry a prefix of their own, and any open removes them.
- **It touches only what this user made:** a folder by its owner on the disk, a container by its label. It checks each entry by itself, a half-finished removal included. It follows no link.
- **It fails no open.** What it cannot tell or end, it leaves.

## A head and its copies

Before Melian writes a head, git adds up what it takes: every file and folder, each at least one 4 KiB block. A head past the workspace's size, 8 GiB unless the caller names another, is refused. Such a copy would have stopped at its first command anyway. Counting folders bounds the count: a tree of ten million empty folders kept a listing of files alone busy past five seconds with nothing printed, and this one is refused in about one.

Melian then asks the disk before it writes a head, and before each copy: for prepare, for a kept result, for the first command and for a reset. One that would leave less than 2 GiB free is refused, and so is a copy past the workspace's size, such as a prepare result kept under a larger one. A copy writes out each link of a file, so each link counts wherever a workspace is measured, while a command runs too.

## Known limits

- **A copy that would share its storage,** as on APFS, is charged its whole size, so a nearly full disk refuses one that would have fitted. macOS's `cp -c` makes a full copy, and does not say so, where it cannot share.
- **A folder's own list of names** is not in the head's sum. The copy that follows measures the head as written, and refuses one past the size.
- **Leftovers stay until the next open.** If no workspace opens again, they stay. A folder an earlier build made names no owner, and stays too.
- **macOS keeps its leftovers.** Apple's `container` adapter does not list its machines by owner yet, so nothing there is swept.
- **A deleted file a command still writes** is not counted. Only the floor of 2 GiB ends that command, and its space comes back when it ends. The maintainer ruled to leave it.
- **A process number in use again** keeps its leftover until that process ends.
- **sandbox-runtime's own proxy helper** outlives a killed Melian. It holds no command.
- **From [issue #788](https://github.com/melian-agent/melian/issues/788),** which closes with this: a peak between two readings a second apart is not seen, removing a folder has no deadline, and a size reading can hold a result for 30 seconds.
- **Memory across several Melians** on one machine is still not counted together. [Issue #840](https://github.com/melian-agent/melian/issues/840) holds a design for it.

## Test

`workspace-sweep.test.ts` holds each rule of the sweep. `docker-workspace-real.test.ts` also gives containers hostile labels and shows that none of them, nor the container one names, is removed. It and `sandbox-workspace-real.test.ts` each kill a real Melian mid-command and open another; the first also shows that a live Melian's container and folder stay. `workspace.test.ts` holds a head at the size and one byte past it, and a disk at the floor and one byte past it.
