# One command dismisses several findings, all or none

Amends: [planted text that is gone is closed at a commit](2026-12-25-planted-text-that-is-gone-is-closed-at-a-commit.md), that `--head` goes with `--kind removed` alone
Amends: [one round after each batch of fixes](2027-01-01-one-round-after-each-batch-of-fixes.md), that the coordinator checks a policy notice's file again after it dismisses it

Status: accepted, for [issue #955](https://github.com/melian-agent/melian/issues/955), on the maintainer's ruling of 27 December 2026 that one command answers several findings. It serves promise 5 of [what Melian promises](../promises.md). The coordinator agreed `--head` for every kind on [1 January 2027](https://github.com/melian-agent/melian/issues/955#issuecomment-8270488880). The rest is the builders', by [the plan](https://github.com/melian-agent/melian/issues/955#issuecomment-8289712097).

## Problem

A review raises four findings. The maintainer reads them, and one reason answers all four. That took four commands. Each one read the shared store, wrote to it and set the status.

There was a second gap. The maintainer reads a change to a workflow file at commit A. Before the answer is recorded, someone pushes commit B, which changes that file again. The answer was then recorded for B, which nobody had read.

## Decision

```
melian dismiss "#12" <finding> <finding> --kind wont-fix --reason "read and accepted" --records git:origin
```

1. **One kind and one reason answer every finding named.** Each gets a record of its own, so each can be replaced later on its own. A finding named twice counts once. So does a report that two of the findings share.
2. **All or none.** Every finding is looked up before any is answered. If some cannot be dismissed, the command says why for each, and answers none.
3. **Each step happens once:** read the store and copy it here, save each report it lacks, write all the answers to this machine, write them all to the store, decide this machine's verdict, and set the status. The order is [the one a single dismissal has](2026-12-28-planted-text-holds-a-review-on-one-machine-too.md).
4. **A write that stops half way is finished by the same command.** A `git:` store takes all the records in one commit. A `dir:` store takes one file at a time, so it can hold some. The second run adds the rest to both stores, and repeats nothing.
5. **A finding only the store reports is answered there.** The command answers the others on this machine too, and names those this machine's review does not hold. With no store named, it refuses a finding this machine's round took from the shared records, since no later review here would read the answer.
6. **`--head` is taken with every kind.** It is the full ID of the commit the person read. The command refuses when the head is another, and writes nothing. With `--records` it asks the host for the head first. Without, it compares the head this clone last fetched, as the command reads nothing else then. It stays optional, but for `--kind removed`. The command a round's comment prints names the commit the round read, so it refuses once the head moves. The coordinator checks that a policy file is the same at the head as where the maintainer read it, and names that head. He [read that line of `AGENTS.md`](https://github.com/melian-agent/melian/pull/1038#issuecomment-8294647395) on 2 January 2027.

## What it gives up

- **The command names the findings refused at the first place that refuses any.** With no store named, the records this machine keeps are asked first, and its stored review second. A finding refused by each takes two runs to show both.
- **Without `--head`, an answer is for whatever head the command finds,** as before.
- **This machine's verdict can need one more run** where a `dir:` store stopped half way through a finding that has merged reports. The stores hold every answer after the second run. The verdict here still counts a merged report until a third, or the next review.
- **No flag answers everything that waits.** It would invite answers nobody had read.
