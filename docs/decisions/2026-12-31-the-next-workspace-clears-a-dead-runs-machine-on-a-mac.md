# On a Mac too, the next workspace clears what a dead run left

Amends: [The next workspace clears what a dead run left](2026-12-25-the-next-workspace-clears-what-a-dead-run-left.md), its limit on macOS, and when a folder may go, on Linux too
Amends: [On macOS, prepare runs on a network that can reach the host](2026-12-13-prepare-on-macos-reaches-the-host.md), "A crash mid-prepare" and the form of the network's owner label

Status: active, for [issue #940](https://github.com/melian-agent/melian/issues/940). It serves promises 17 and 23 of [what Melian promises](../promises.md). The maintainer answered "940 yes" on 1 January 2027, his time, in the coordinator's session, which let an agent build and test this on his Mac. Every other choice below is the builder's. Several came from the reviews of [pull request #1009](https://github.com/melian-agent/melian/pull/1009), and the coordinator agreed to them.

## The problem

On a Mac each command runs in a small virtual machine under Apple's `container` tool. When Melian was killed, nothing stopped that machine. A prepare command, such as `npm ci`, kept running with the Mac and its local network in reach. The maintainer accepted that until [issue #788](https://github.com/melian-agent/melian/issues/788), which closed with a fix for Linux alone.

## The decision

The sweep that Linux has now covers the Mac. The Mac's adapter does two things for it:

- It tells whose each is. A machine is a run's when the one thing it mounts from this Mac is a copy in that run's folder, whose name holds the owner. A prepare network mounts nothing, so it carries the label `melian.owner`, in the form Docker's containers have.
- It lists them in `left`: machines first, then networks, since the tool deletes no network that a machine is on.

**A mounted folder goes only when a second listing, read after everything else, allows it.** That listing must hold nothing of the folder's owner, and nothing whose owner Melian cannot read, since that could write any folder. Problem: the first listing was the only one. A Melian killed just after it started the tool's client left a machine that was not in any list for a moment. The folder went, and then the machine ran. On a real Mac that happened in 8 of 8 tries during prepare. The tool had refused to delete the network, since the coming machine was already tied to it. Now a network still listed keeps the folder, and it happened in none of 8. The rule is in the shared sweep, so Docker on Linux has it too.

Three things differ from Docker:

- **The name must be Melian's too.** The tool has no ID but the name its maker chose. So Melian deletes only what has a name of the form it gives and an owner that is gone. The form also keeps a name such as `--all` from reading as an option of the tool, which would delete every machine.
- **A machine's owner comes from its mount, and it has no label.** The mount is the fact the rule is about: what the machine can write. A label beside it can only agree or be wrong. This branch had both at first. A machine with no label, as an earlier build's has, or with one Melian could not read, then lost its folder while it ran on.
- **The folder's name decides, under any parent.** Two shells on one Mac can have two temporary directories; a coding agent's sandbox sets its own. A run that crashed there leaves a machine that an open from a plain terminal must still delete, or the Mac stays in its reach. The name holds this Mac's hash, a process number that is gone and random digits, so nobody else's folder has it by chance. It also reads the same where the tool lists `/private/var` for `/var`. The sweep still removes folders from its own temporary directory alone.
- **No label names the user.** The tool's service runs for one user and refuses any other, so its list holds only that user's.

## Where Melian looks for the tool

Melian looked only at `/usr/local/bin/container`, where Apple's installer puts the tool. Homebrew links it at `/opt/homebrew/bin/container`, so on a Mac set up that way Melian opened no workspace. The maintainer ruled "Trust Homebrew" on 1 January 2027, his time, in the coordinator's session, as the coordinator told the builder. Melian now looks there second, and uses the installer's copy where both exist. The list stays fixed, and never comes from `PATH`.

**What it gives up:** the person who installed Homebrew can write its folder without an administrator's password. So can any program they run, which could put another program where Melian looks for the tool. The installer's folder needs the password.

## What happens when something is wrong

| Case | What Melian does |
| --- | --- |
| A machine of Melian's name mounts a folder above, below or beside a run's copy, or the tool does not say what it mounts | Leaves it, and keeps every mounted folder. Still deletes what it can tell is a dead run's |
| A machine of Melian's name mounts nothing from this Mac | Leaves it. It can write no folder, so it keeps none |
| A machine has a label written to mislead | Ignores the label |
| A machine with any other name mounts a run's folder, or a folder inside it, or the tool does not say what it mounts | Never ends it, and keeps that run's folder, or every mounted folder where the tool does not say |
| A person gives a machine a name like Melian's and mounts a dead run's copy alone | Deletes that machine, and nothing else |
| A network's label names no owner, as an earlier build's does | Leaves it, and keeps every mounted folder, since a machine may still be joining it |
| The machine is a live Melian's | Leaves it |
| The dead Melian's process number is in use again | Leaves it until that process ends |
| Two Melians open at once | Both delete. What is no longer in the second listing has ended, whoever deleted it |
| A machine's network is already gone | Deletes the machine, whose listing needs no network |
| Another machine is on a dead run's network | The tool refuses to delete the network. It and the run's folders stay |
| The tool fails, or its list cannot be read | Deletes nothing, and keeps every folder a machine may write |
| Only the networks cannot be listed | Still deletes the machines, and keeps every mounted folder |
| The tool hangs | Ends each call after 30 seconds, and reads it as a failure |
| A machine cannot be deleted | Keeps its run's folders, and the next open tries again |
| A name is used again between the list and the delete | Cannot happen by chance: each name holds 64 random bits, drawn for one machine or network, and nothing in Melian names one itself. A caller that does must never give a name twice. Reading the entry again first would only narrow that gap, since the tool has no delete that checks an owner |

## Known limits

- **A Mac can change its host name** when it joins another network. What was made under the old name then reads as another host's, and stays.
- **A command's machine still being made** when Melian dies can appear after both listings. The tool refuses a folder that is not there, so this takes a crash after it has looked for the folder and before it lists the machine. The dead run's folder then goes, and the machine runs on, with no network and no files, until the next open deletes it. A machine for prepare has a network, which keeps the folder.
- **A person's own machine that mounts a folder above** the temporary directory, such as the whole disk, keeps no run's folder.
- **One thing whose owner Melian cannot read keeps every mounted folder** until someone removes it, and no review says so. A person sees the disk fill. The likely one is a network that an earlier build left. `melian doctor` lists it already, with the command that removes it, so doctor gained nothing here. A machine is unlikely, since each one Melian makes mounts one copy. `container ls -a` shows it, by a name that starts `melian-ws-`, and `container delete --force` with that name removes it.
- **Each call that hangs costs an open 30 seconds,** one after another.

## Test

`container-workspace.test.ts` holds each rule against a stand-in for the tool. `container-workspace-real.test.ts` kills a real Melian during prepare and during a command, beside a second machine of the same run, once under another temporary directory. It opens two workspaces at once, and finds both machines, the network and the folders gone and a live Melian's in place. `container-workspace-client.test.ts` stalls each call in turn and sees the sweep end. It passed on `container` 1.8.0 under macOS 27.3.1 on 2026-12-31. Neither CI nor a cloud session has the tool, so run the file on a Mac after a change here.
