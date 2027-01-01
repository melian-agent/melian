# On a Mac too, the next workspace clears what a dead run left

Amends: [The next workspace clears what a dead run left](2026-12-25-the-next-workspace-clears-what-a-dead-run-left.md), its limit on macOS
Amends: [On macOS, prepare runs on a network that can reach the host](2026-12-13-prepare-on-macos-reaches-the-host.md), "A crash mid-prepare" and the form of the network's owner label

Status: active, for [issue #940](https://github.com/melian-agent/melian/issues/940). It serves promises 17 and 23 of [what Melian promises](../promises.md). The maintainer answered "940 yes" on 1 January 2027, his time, in the coordinator's session, which let an agent build and test this on his Mac. Every choice below is the builder's.

## The problem

On a Mac each command runs in a small virtual machine under Apple's `container` tool. When Melian was killed, nothing stopped that machine. A prepare command, such as `npm ci`, kept running with the Mac and its local network in reach. The maintainer accepted that until [issue #788](https://github.com/melian-agent/melian/issues/788), which closed with a fix for Linux alone.

## The decision

The sweep that Linux has now covers the Mac, with no change of its own. The Mac's adapter does two things for it:

- It labels each machine and each prepare network `melian.owner`, with the owner's name in the form the folders and Docker's containers carry. The earlier label, a process number and a start time, names no owner now, so what an earlier build left stays, and `melian doctor` lists its networks.
- It lists them in `left`: machines first, then networks, since the tool deletes no network that a machine is on.

Two things differ from Docker:

- **The name must be Melian's too.** The tool has no ID but the name its maker chose. So Melian deletes only what has a name of the form it gives and a label whose owner is gone. The form also keeps a name such as `--all` from reading as an option of the tool, which would delete every machine.
- **No label names the user.** The tool's service runs for one user and refuses any other, so its list holds only that user's.

## What happens when something is wrong

| Case | What Melian does |
| --- | --- |
| A label names another machine, holds an added line or space, or names another host | Leaves the machine, and the one it names |
| A person copies both a dead run's label and the form of its name | Deletes that one thing, and nothing else |
| The machine is a live Melian's | Leaves it |
| The dead Melian's process number is in use again | Leaves it until that process ends |
| Two Melians open at once | Both delete. The one that fails asks for the list again, and a machine no longer there counts as ended |
| A machine's network is already gone | Deletes the machine, whose listing needs no network |
| Another machine is on a dead run's network | The tool refuses to delete the network, and it stays |
| The tool fails, or its list cannot be read | Deletes nothing, and keeps every folder a machine may write |
| Only the networks cannot be listed | Still deletes the machines |
| The tool hangs | Ends each call after 30 seconds, and reads it as a failure |
| A machine cannot be deleted | Keeps its run's folders, and the next open tries again |

A network holds no command, so one that stays keeps no folder.

## Known limits

- **A Mac can change its host name** when it joins another network. What was made under the old name then reads as another host's, and stays.
- **A machine still being made** when Melian dies can appear after the next open has listed them. The open after that deletes it.
- **A machine left alone with no network** shows in no report of Melian's. `melian doctor` lists networks and the machines on them.
- **Each call that hangs costs an open 30 seconds,** one after another.

## Test

`container-workspace.test.ts` holds each rule against a stand-in for the tool. `container-workspace-real.test.ts` kills a real Melian during prepare and during a command, opens two workspaces at once, and finds the machine, its network and its folder gone and a live Melian's in place. It passed on `container` 1.8.0 under macOS 27.3.1 on 2026-12-31. Neither CI nor a cloud session has the tool, so run the file on a Mac after a change here.
