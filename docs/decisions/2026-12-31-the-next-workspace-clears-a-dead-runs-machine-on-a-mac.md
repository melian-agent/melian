# On a Mac too, the next workspace clears what a dead run left

Amends: [The next workspace clears what a dead run left](2026-12-25-the-next-workspace-clears-what-a-dead-run-left.md), its limit on macOS, and when a folder may go, on Linux too
Amends: [On macOS, prepare runs on a network that can reach the host](2026-12-13-prepare-on-macos-reaches-the-host.md), "A crash mid-prepare" and the form of the network's owner label

Status: active, for [issue #940](https://github.com/melian-agent/melian/issues/940). It serves promises 17 and 23 of [what Melian promises](../promises.md). The maintainer answered "940 yes" on 1 January 2027, his time, in the coordinator's session, which let an agent build and test this on his Mac. Every other choice below is the builder's. Several came from the reviews of [pull request #1009](https://github.com/melian-agent/melian/pull/1009), and the coordinator agreed to them.

## The problem

On a Mac each command runs in a small virtual machine under Apple's `container` tool. When Melian was killed, nothing stopped that machine. A prepare command, such as `npm ci`, kept running with the Mac and its local network in reach. The maintainer accepted that until [issue #788](https://github.com/melian-agent/melian/issues/788), which closed with a fix for Linux alone.

## The decision

The sweep that Linux has now covers the Mac. The Mac's adapter does two things for it:

- It tells what each machine mounts, and whose a machine of Melian's is. A prepare network mounts nothing, so it carries the label `melian.owner`, in the form Docker's containers have.
- It lists them in `left`: machines first, then networks, since the tool deletes no network that a machine is on.

**A mounted folder goes only when a second listing, read after everything else, allows it.** Problem: the first listing was the only one. A Melian killed just after it started the tool's client left a machine that was not in any list for a moment. The folder went, and then the machine ran. On a real Mac that happened in 8 of 8 tries during prepare. The tool had refused to delete the network, since the coming machine was already tied to it. Now a network still listed keeps the folder, and it happened in none of 8. The rule is in the shared sweep, so Docker on Linux has it too.

**In that listing, a machine keeps every folder it can write, whatever its name.** That is a folder it mounts, one that holds what it mounts, and one that lies inside what it mounts. Melian compares the real paths, with every link followed and each name in the case the disk has. A mount that Melian cannot read or resolve counts as mounting everything. So a machine that mounts the whole disk keeps every dead run's folder while it is listed. Problem: Melian used to look for a run's name in the path as the tool printed it. A link, a folder above, or a folder renamed to `.trash` has no such name in its path, and its folder went under a machine that could write it. Docker's containers and the prepare networks still go by their labels. Docker's short list leaves out the full paths, so mounts would need another call for each container. What gives no mounts keeps its owner's folders, or every mounted folder when its owner cannot be read.

**Ending is stricter than keeping.** Melian ends a machine only when its name has Melian's form and the one thing it mounts is a copy in a dead run's folder, by its real path. So a link with a dead run's name that leads to a live run's folder ends nothing. A path that no longer exists is taken as written, past the part that does, since nothing live can be there. Otherwise a machine whose folder is gone would run for good. A link to nowhere ends nothing.

Other things differ from Docker:

- **The name must be Melian's too.** The tool has no ID but the name its maker chose. So Melian deletes only what has a name of the form it gives and an owner that is gone. The form also keeps a name such as `--all` from reading as an option of the tool, which would delete every machine.
- **A machine has no label.** What it mounts is the fact the rule is about. A label beside it can only agree or be wrong, and this branch had both at first.
- **The folder's name decides, under any parent.** Two shells on one Mac can have two temporary directories; a coding agent's sandbox sets its own. A run that crashed there leaves a machine that an open from a plain terminal must still delete, or the Mac stays in its reach. The name holds this Mac's hash, a process number that is gone and random digits, so nobody else's folder has it by chance. The sweep still removes folders from its own temporary directory alone.
- **No label names the user.** The tool's service runs for one user and refuses any other, so its list holds only that user's.

## Where Melian looks for the tool

Melian looked only at `/usr/local/bin/container`, where Apple's installer puts the tool. Homebrew links it at `/opt/homebrew/bin/container`, so on a Mac set up that way Melian opened no workspace. The maintainer ruled "Trust Homebrew" on 1 January 2027, his time, in the coordinator's session, as the coordinator told the builder. Melian now looks there second, and uses the installer's copy where both exist. The list stays fixed, and never comes from `PATH`.

**What it gives up:** the person who installed Homebrew can write its folder without an administrator's password. So can any program they run, which could put another program where Melian looks for the tool. The installer's folder needs the password.

## What happens when something is wrong

| Case | What Melian does |
| --- | --- |
| A machine of Melian's name mounts anything but one copy in a run's folder | Never ends it, and keeps the folders it can write |
| A machine of Melian's name mounts nothing from this Mac | Leaves it. It can write no folder, so it keeps none |
| A machine has a label written to mislead | Ignores the label |
| A machine has any other name | Never ends it, and keeps the folders it can write |
| The tool does not say what a machine mounts, or the path cannot be resolved | Keeps every mounted folder |
| A person gives a machine a name like Melian's and mounts a dead run's copy alone | Deletes that machine, and nothing else |
| A network's label names no owner, as an earlier build's does | Leaves it, and keeps every mounted folder, since a machine may still be joining it |
| The machine is a live Melian's | Leaves it |
| The dead Melian's process number is in use again | Leaves it until that process ends |
| Two Melians open at once | Both delete. What is no longer in the second listing has ended, whoever deleted it |
| A machine's network is already gone | Deletes the machine, whose listing needs no network |
| Another machine is on a dead run's network | The tool refuses to delete the network. It and the run's folders stay |
| The tool fails, or its list cannot be read | Deletes nothing, and keeps every folder a machine may write |
| Only the networks cannot be listed | Still deletes the machines, and keeps every mounted folder |
| The tool hangs | Stops its own call after 30 seconds, with a signal the tool cannot ignore, and reads it as a failure |
| A machine cannot be deleted | Keeps its run's folders, and the next open tries again |
| A name is used again between the list and the delete | Cannot happen by chance: each name holds 64 random bits, drawn for one machine or network, and nothing in Melian names one itself. A caller that does must never give a name twice. Reading the entry again first would only narrow that gap, since the tool has no delete that checks an owner |

## Known limits

- **A Mac can change its host name** when it joins another network. What was made under the old name then reads as another host's, and stays.
- **A command's machine still being made** when Melian dies can appear after both listings. The tool refuses a folder that is not there, so this takes a crash after it has looked for the folder and before it lists the machine. The dead run's folder then goes, and the machine runs on, with no network and no files, until the next open deletes it. A machine for prepare has a network, which keeps the folder.
- **One folder has two real paths on a Mac.** `/System/Volumes/Data/private/var` is `/private/var`, and macOS's resolver leaves each as it is. A machine that mounts the first spelling, or `/System/Volumes/Data` itself, keeps no folder. Nobody meets it without typing that path. Comparing the disk's own numbers for each folder would catch the one and still miss the other.
- **A person's stopped machine whose folder they have deleted** keeps every dead run's folder while the tool lists it. It costs disk, and nothing else.
- **One thing Melian cannot read keeps every mounted folder** until someone removes it, and no review says so. A person sees the disk fill. The likely one is a network that an earlier build left. `melian doctor` lists it already, with the command that removes it, so doctor gained nothing here. For a machine, `container ls -a` shows each one, and `container delete` with its name removes it.
- **Each call that hangs costs an open 30 seconds,** one after another.

## Test

`container-workspace.test.ts` holds each rule against a stand-in for the tool. `container-workspace-real.test.ts` kills a real Melian during prepare and during a command, beside a second machine of the same run, once under another temporary directory. It opens two workspaces at once, and finds both machines, the network and the folders gone and a live Melian's in place. `container-workspace-client.test.ts` stalls each call in turn, in a process that ignores the first signal, and sees the sweep end. It passed on `container` 1.8.0 under macOS 27.3.1 on 2026-12-31. Neither CI nor a cloud session has the tool, so run the file on a Mac after a change here.
