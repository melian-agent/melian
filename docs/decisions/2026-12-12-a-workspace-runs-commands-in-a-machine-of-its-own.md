# A workspace runs commands in a machine of its own

Status: built for macOS by [issue #778](https://github.com/melian-agent/melian/issues/778)'s first pull request. It rests on the maintainer's rulings of 2026-12-12, in the coordinator's session, which the coordinator relayed on [issue #652](https://github.com/melian-agent/melian/issues/652). Each choice below says whose it is.

Choice: Melian runs a reviewer's commands in a workspace, a writable copy of a head's tree behind one port. On macOS each command runs in a Linux machine of its own that Apple's `container` tool starts, under the rules below.

Why: a model writes the commands after reading the diff, so text planted in a change can steer them, and whatever they can read can leave through their output. The place they run carries the whole boundary. On macOS sandbox-runtime lets a process read other processes' environments through `sysctl` and launchd's through `launchctl`, as [the attacking review of the first rulings](https://github.com/melian-agent/melian/issues/652#issuecomment-7641510448) found; a machine of its own shows nothing of the host but the copy.

## The maintainer's rulings

Quoted from [the first set](https://github.com/melian-agent/melian/issues/652#issuecomment-7641042332) and [his answers to the attacking review](https://github.com/melian-agent/melian/issues/652#issuecomment-7642068047), both given on 2026-12-12 in the coordinator's session:

- A reviewer with a shell as a stage of Melian: "shell reviewer, design it".
- The boundary: "B, with C later", where C is a container or micro virtual machine that holds no secret, with the model's loop outside it. On macOS: "container on Mac."
- The workspace is kept for the conversation, with a way back to the pristine tree: "yes to allowing keeping workspace, provide a tool for the session to clear previous changes, don't require verifier to re-run finding." To recording whether a cited command ran in a clean workspace: "flag yes".
- The reuse key: "ignore host programs, beyond the allowlisted dirs, rather than node specific."
- The reviewer's model: "opus reviewer".

The coordinator's readings of these, which the maintainer was shown, are on issue #652: the stage reaches its workspace through one port, evidence is a command and never a Node script, and the repository says in base policy how its workspace is prepared.

## The coordinator's rules

The coordinator added nine rules to issue #778 on 2026-12-12, from an attacking review of 47 independent tests against Apple's `container` 1.7.1, as [its reading](https://github.com/melian-agent/melian/issues/778#issuecomment-7648818593) records. They tighten the design and change no ruling:

1. One machine a command, killed by name when the command ends and at every bound, never by a signal to the client.
2. Prepare in a machine of its own, on a network that reaches the internet and neither the host nor another machine; where the tool cannot give one, no workspace opens.
3. The kept prepare result keyed by the image digest, the prepare commands, Melian's version and every file prepare reads.
4. Commands run as an unprivileged user, so a process limit binds.
5. The host touches a workspace only through three routines, write, read and remove, none of which follows a link, and runs no git or other tool that reads configuration inside one.
6. A wall clock on every command, a size limit and a free-space floor, each ending in a kill.
7. The clean-workspace fact comes only from Melian's own actions.
8. Records hold file names as data.
9. The environment is the image's own and nothing of the host's, and the design says so.

## The builder's choices

Builder agent, on issue #778. Where the brief left a choice, the builder took the stricter reading:

- Rule 2 cannot be met under `container` 1.7.1, measured on 2026-12-12 with a listener on the host. A network made with `container network create` reached the internet and no machine on another network, but also the host's listener, through its gateway and through the host's LAN address. An `--internal` network reached the host and not the internet. So a recipe with prepare commands opens no workspace on macOS, and `melian doctor` says why. A recipe without prepare commands opens one with no network at all, since rule 2 governs prepare's network and such a workspace has none. The kept result and its key are built and tested on a fake adapter, ready for an adapter that can meet rule 2.
- Rule 3's "every file prepare reads" is the head's whole tree, by its tree ID, since prepare can read any file in the copy. Two heads share a kept result only when their trees are identical. Melian's version is the `workspace` producer's code version with the install's digest; an install Melian cannot identify keeps and reuses nothing.
- The machine's root is read-only, with a memory-backed `/tmp`, so a command cannot fill the host's disk through the machine's own disk. `HOME` is `/tmp`, a value of Melian's and not the host's, since uid 1000 can write nowhere else there. The process limit is 512, memory 4 GiB and CPUs 4.
- The limits: a command runs 5 minutes by default and at most an hour, prints 1 MiB by default and at most 16 MiB, and its copy holds 8 GiB by default and at most 64 GiB on disk. The host keeps 2 GiB free. Size and free space are read every second, and once more after a command exits and its machine has ended, before its result is decided. A size reading has 30 seconds; one that takes longer counts as past the limit, and no reading delays ending a command. A copy whose root or any directory cannot be read counts as past its limit.
- The size reading asks `du -s -k -P -x`, the authority on what a tree holds, rather than walking by path. Two probes on macOS decided it, a command swapping a directory for a link to an outside directory holding 8 MiB, and a command making and removing 80 files in a loop: over 5,113 and 4,640 readings in six seconds each, `du` never counted the outside file, and its only errors named entries that had vanished. The old Node walk followed the swapped link, by a probe of the round on the head, and read a vanished entry as past the limit. `du` walks by directory handle, BSD's through `fts` and GNU's through `openat`, so a path swapped after its listing is never reopened. Every error line `du` prints must end with `No such file or directory`, or the reading fails; no window is known to remain.
- A command that never started still uses up its copy: the next command in it is not clean.
- The adapter pulls no image. A missing one opens no workspace, and the reason names the command that pulls it, so Melian never fetches on the host by itself.
- Once a machine will not stop after five kills, the workspace touches nothing of its copy again, since the command may still be writing it: no command, read, write, reset or removal. That holds on every path that ends a command, a command that never started and a prepare command included, and `close` then returns the scratch's path with the reason. `close` during a run ends the command and waits for a confirmed ending before it removes anything.

## What it gives up

The machine is the boundary, so an escape through its kernel or the shared filesystem is an escape. A machine holds no deadline of its own: if Melian dies mid-command it runs on until someone kills it. Extended attributes a command sets reach the host's copy of a file, and go with the copy.

Three gaps the reviews of the first head found are the maintainer's to rule on, so the coordinator took them to him and this pull request leaves them open:

- The size limit counts only files a directory names. A command that deletes a file it still holds open and keeps writing it passes the limit unseen; the 2 GiB free-space floor still ends it.
- A kept prepare result is reused whenever its key matches, though prepare fetches over the network and can read the clock, so a later prepare might have fetched or written something else.
- Writing the head's tree and cloning it run on the host before any time, size or free-space bound starts, so a head whose tree expands to more than the disk holds fills it.

A process killed while it publishes a kept prepare result leaves its `.staging-<random>` directory in the keep directory, and nothing sweeps it yet. The repository's `CacheScratch` does not fit without change, so the builder raised it with the coordinator rather than adding a mechanism.

[design.md](../design.md#a-workspace-runs-commands-in-a-machine-of-its-own) sets out the whole design.
