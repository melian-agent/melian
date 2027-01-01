# On a Mac too, the next workspace clears what a dead run left

Amends: [The next workspace clears what a dead run left](2026-12-25-the-next-workspace-clears-what-a-dead-run-left.md), its limit on macOS, and when a folder may go, on Linux too
Amends: [On macOS, prepare runs on a network that can reach the host](2026-12-13-prepare-on-macos-reaches-the-host.md), "A crash mid-prepare" and the form of the network's owner label

Status: active, for [issue #940](https://github.com/melian-agent/melian/issues/940). It serves promises 17 and 23 of [what Melian promises](../promises.md). The maintainer answered "940 yes" on 1 January 2027, his time, in the coordinator's session, which let an agent build and test this on his Mac. Every choice below is the builder's. Three came from the first reviews of [pull request #1009](https://github.com/melian-agent/melian/pull/1009), on the coordinator's reading of them.

## The problem

On a Mac each command runs in a small virtual machine under Apple's `container` tool. When Melian was killed, nothing stopped that machine. A prepare command, such as `npm ci`, kept running with the Mac and its local network in reach. The maintainer accepted that until [issue #788](https://github.com/melian-agent/melian/issues/788), which closed with a fix for Linux alone.

## The decision

The sweep that Linux has now covers the Mac. The Mac's adapter does two things for it:

- It labels each machine and each prepare network `melian.owner`, with the owner's name in the form the folders and Docker's containers carry. The networks' earlier label, a process number and a start time, names no owner now, so a network an earlier build left stays, and `melian doctor` lists it.
- It lists them in `left`: machines first, then networks, since the tool deletes no network that a machine is on.

**A mounted folder goes only when a second listing, read after everything else, allows it.** That listing must hold nothing of the folder's owner, and nothing whose owner the tool does not say. Problem: the first listing was the only one. A Melian killed just after it started the tool's client left a machine that was not in any list for a moment. The folder went, and then the machine ran. On a real Mac that happened in 8 of 8 tries during prepare. The tool had refused to delete the network, since the coming machine was already tied to it. Now a network still listed keeps the folder, and it happened in none of 8. The rule is in the shared sweep, so Docker on Linux has it too.

Three things differ from Docker:

- **The name must be Melian's too.** The tool has no ID but the name its maker chose. So Melian deletes only what has a name of the form it gives and an owner that is gone. The form also keeps a name such as `--all` from reading as an option of the tool, which would delete every machine.
- **A machine with no label belongs to the run whose folder it mounts.** An earlier build put no label on a machine, but its folder already had the owner's name, and the tool lists what a machine mounts. Without this, the first open after an upgrade removed the folder and left its machine writing. Now it deletes the machine first.
- **No label names the user.** The tool's service runs for one user and refuses any other, so its list holds only that user's.

## What happens when something is wrong

| Case | What Melian does |
| --- | --- |
| A machine of Melian's name has no label, and the tool does not say what it mounts, or it mounts two runs' folders | Leaves it and every mounted folder, and still deletes the machines it can tell are a dead run's |
| A label names another machine, holds an added line or space, or names another host | Leaves the machine, and the one it names |
| A person copies both a dead run's label and the form of its name | Deletes that one thing, and nothing else |
| The machine is a live Melian's | Leaves it |
| The dead Melian's process number is in use again | Leaves it until that process ends |
| Two Melians open at once | Both delete. What is no longer in the second listing has ended, whoever deleted it |
| A machine's network is already gone | Deletes the machine, whose listing needs no network |
| Another machine is on a dead run's network | The tool refuses to delete the network. It and the run's folders stay |
| The tool fails, or its list cannot be read | Deletes nothing, and keeps every folder a machine may write |
| Only the networks cannot be listed | Still deletes the machines, and keeps every mounted folder |
| The tool hangs | Ends each call after 30 seconds, and reads it as a failure |
| A machine cannot be deleted | Keeps its run's folders, and the next open tries again |
| A name is used again between the list and the delete | Cannot happen by chance: each name holds 64 random bits, drawn for one machine or network. Reading the entry again first would only narrow that gap, since the tool has no delete that checks an owner |

## Known limits

- **A Mac can change its host name** when it joins another network. What was made under the old name then reads as another host's, and stays.
- **A machine still being made with no network** when Melian dies can appear after both listings. Its folder is then gone, and the open after that deletes it. One being made for prepare has a network, which keeps the folder.
- **A machine Melian leaves alone** can keep folders on the disk for good, and nothing says so unless it is on a prepare network, which `melian doctor` lists with its machines. `container ls -a` shows every one, by a name that starts `melian-ws-`, and `container delete --force` with that name removes it.
- **Each call that hangs costs an open 30 seconds,** one after another.

## Test

`container-workspace.test.ts` holds each rule against a stand-in for the tool. `container-workspace-real.test.ts` kills a real Melian during prepare and during a command, beside a machine as an earlier build made it. It opens two workspaces at once, and finds both machines, the network and the folders gone and a live Melian's in place. `container-workspace-client.test.ts` stalls each call in turn and sees the sweep end. It passed on `container` 1.8.0 under macOS 27.3.1 on 2026-12-31. Neither CI nor a cloud session has the tool, so run the file on a Mac after a change here.
