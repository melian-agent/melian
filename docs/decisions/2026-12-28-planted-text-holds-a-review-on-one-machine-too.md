# Planted text holds a review on one machine too

Amends: [Melian's local store prunes only the cache it can rebuild](2026-11-14-store-retention.md), one more part that is kept, `records/`
Amends: [Planted text that is gone is closed at a commit](2026-12-25-planted-text-that-is-gone-is-closed-at-a-commit.md), that `--kind removed` needs `--records`, and that each touched file has a limit of its own
Amends: [`melian dismiss` answers from the shared records](2026-12-26-melian-dismiss-answers-from-the-shared-records.md), what the command does with no `--records`

Status: active, for [issue #915](https://github.com/melian-agent/melian/issues/915). It serves promise 16 of [what Melian promises](../promises.md). The coordinator chose the first of [the plan's](https://github.com/melian-agent/melian/issues/915#issuecomment-8096038750) two ways [on the issue](https://github.com/melian-agent/melian/issues/915#issuecomment-8096044208). It is not a ruling. The maintainer asked for [the two bounds and tests](https://github.com/melian-agent/melian/issues/915#issuecomment-8135380024) on 28 December 2026.

## Problem

A review that planted text could have steered does not count until a person has looked. That held for shared reviews alone. On one machine, each of these passed:

- A person says the text is real and leaves it there.
- The same version is reviewed again, and the lens misses the text.
- A push changes another file, and the next review misses it.

A repository that shares no reviews sets its status from such a review.

## Choice

**Every review and every `melian dismiss` writes its records on its own machine, and the coverage reader decides from them whether planted text waits.** Two earlier drafts gave the machine a rule of its own, and a reader broke both. Each gap was in the second copy of a rule.

1. **The store.** `records/` in Melian's folder in the clone, a `DirectoryRecordStore` in the form a review shares. Test runs write `scripted/records/`. It is written whatever the base says of a store's writers, since only this machine writes it.
2. **What was read is copied too.** A record names others. A review that acts on a named store, or writes to one, copies every record of the changeset it read there. Otherwise the machine's store would hold a round and lack what it names, and [a missing record stops every review](2026-12-25-a-missing-record-stops-every-review.md).
3. **The wait is derived.** `CoverageReader.waiting` gives the reports no person has answered. A review, `melian findings`, `melian dismiss` and `melian publish` ask it each time, and show the verdict as not reviewed while there is one. The stored verdict never says so, so an answer brings it back at once. `melian findings --records` asks it of the store it was given.
4. **`melian dismiss` with no `--records` answers in this store,** by the rules a shared store has. So planted text is dismissed by its own ID alone, and `--kind removed` works. A finding the store does not report, such as a static check's, is dismissed in the machine's storage as before.
5. **`melian publish` posts nothing while one waits.** It sets `melian/review` to `error`, unless the repository shares its reviews. There [the shared reviews decide the status](2026-12-28-publishing-needs-a-shared-review.md), and wait by the same rule for a report they hold.
6. **A lens past its findings limit may still report planted text.** Otherwise ordinary findings a change invites could fill the limit and hide it.
7. **The look for text a person called removed reads at most 64 MiB,** the touched files on both sides together. Each file had a limit and their number had none. Past it, or where git lacks a file, the command refuses.

## What it gives up

- A wrong report of planted text stops a local review until someone answers it.
- An older Melian wrote no such records. A false alarm dismissed under one does not answer a report made since, so the person is asked once more. Its form also took planted text along with an ordinary finding on the same line, and nothing stored tells the two apart.
- A range and a pull request number are different reviews to Melian, as they are for dismissals. A report under `main...feature` is unknown under `#7`.
- A colleague's record copied here still counts here if the base later stops trusting its writers. It trusted them when the review read them.
- Where a repository shares its reviews, an answer a colleague gave in the shared store is unknown here until a review or a dismissal on this machine reads that store. Until then `melian publish` here refuses, and prints the command that answers.
- A person can delete `records/`. The next review then knows nothing of an earlier report.
- `melian findings --round` shows what one round decided then, and no wait.
- Every review waits for its walkthrough before it writes its round, as one with `--records` did. The command waited for it before it ended anyway.
- The store grows, about 1 MB for a pull request, and nothing removes it. [The retention decision](2026-11-14-store-retention.md) keeps it as it keeps changeset files.

[Issue #914](https://github.com/melian-agent/melian/issues/914) builds on this store: there a plain review acts on all of it.
