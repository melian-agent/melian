# Melian stores facts and derives state

Status: ruled by the maintainer on 2026-12-11, in the coordinator's session. Reading a defect in how [pull request #742](https://github.com/melian-agent/melian/pull/742) keeps its coverage record, he asked: "doesn't ledger by name already implies an immutable stream of records? I think this confusion has lead to a whole class of defects". He then said: "we should record this as an overall principle for Melian". The wording below is the coordinator's. Nothing in it is built by this decision.

## Problem

Melian decides things from history: which round stands, which dismissal holds, what a lens has already read, what a later round still owes. There are two ways to keep what such a decision needs. One keeps the facts, each written once, and works the answer out when it is asked. The other keeps the answer, and rewrites it as things happen.

A kept answer is right only while every write lands in the right order. Reviews of two heads overlap, tasks finish out of order, a crash falls between two writes, and a second host writes at once. Each of those is a case someone must think of, and review finds them one at a time.

Example: [pull request #742](https://github.com/melian-agent/melian/pull/742) added a coverage record, called a ledger in conversation and built as a document that every round rewrites. It holds one latest entry for each file and lens, an epoch for each file, a pending area that a promotion step empties, and a snapshot of each finding's citations that each round replaces whole. Three rounds and Codex's review then found eight defects of one kind:

- An older head's review that finishes after a newer head's overwrites the newer entries.
- The first fix for that kept the wrong order: it let the round minted last write, and a round is minted when its review nears its end, so the slow older review still won.
- A round on a head with several merge bases leaves stale entries that count again later.
- A file reverted to its base never has its entry retired.
- An entry promoted late looks newer than the injection finding that voided it.
- Re-adjudicating a dismissal erases every finding's citations.
- Pending entries outlive a review that died.
- The rule that an injection finding voids a file is skipped on paths that do not reach the write.

None of the eight can happen to facts that are only ever added. Nothing is overwritten, retired, promoted or pruned. [The shared record decision](2026-11-13-shared-record-behind-a-store-port.md) had already said so for coverage: "The record is a set of immutable facts, one per record", "Nothing orders rounds by mint", and coverage is what a reader computes from the records. The coordinator approved a plan that stored the answer in a document, against that, and review paid for it.

## Choice

1. **A stored thing a decision reads is a record.** A record states one fact: what a lens was shown and what it said, a verification, a round and what it read, a dismissal, a post. It is written once. No later write edits it, replaces it or deletes it.
2. **State is derived.** What is covered, what is owed, which round stands, which dismissal holds, what is latest: a reader computes each from the records and git when it is asked. Melian stores no such answer where a decision will read it back.
3. **Order comes from what the records say.** A record carries what orders it: the revision it is about, the records it read, the round it belongs to. No decision rests on which write landed last or which task finished last.
4. **Everything else stored is working state or a cache.** Working state belongs to one running task and matters to nothing once that task ends. A cache can be deleted and rebuilt from the records and git, to the same answer. Neither is ever the only copy of something a decision needs.
5. **The names tell the truth.** "Ledger", "log", "record" and "history" name things that are only added to. A thing that is rewritten is called state or a cache, in code, documents and conversation.

A new stored shape says which of the three it is: a record, working state, or a cache. For a record's reader, two tests are owed. The first folds the same records in two different arrival orders and gets the same answer. The second deletes what was derived and gets the same answer again.

## What it does not change

[The shared record decision](2026-11-13-shared-record-behind-a-store-port.md) stands: this states its rule for every decision Melian makes, not for the shared record alone. That decision keeps one compare-and-set cell for each changeset, the publication lease, and a kind of record that a later record of the same kind supersedes, such as a dismissal or a post. Both stand. A superseding record is still a record: the earlier one is not edited, and which one holds is what a reader computes.

Pi Durable's documents remain where a running review keeps its working state. [Issue #369](https://github.com/melian-agent/melian/issues/369) sorts the documents Melian stores into record kinds and working state, and this decision re-sorts none of them. A document that is rewritten in place and that a decision reads across rounds, across heads or across hosts breaks rule 2; raise it as a defect when one is found.

## What follows

The coverage document of pull request #742 breaks rules 1 to 3. No round and no gate reads it yet. It is replaced by a reader over records before anything does, in the work [issue #732](https://github.com/melian-agent/melian/issues/732) tracks, with its own decision. [Pull request #748](https://github.com/melian-agent/melian/pull/748), which repaired that document's ordering, was closed unmerged on 2026-12-11 by the maintainer's word, in the coordinator's session.

No lens gains a rule here. A first draft added one, `stored-answer`, to the durability lens, and its review showed the lens keeps only a finding that names a crash, a restart or an interleaving, which several stored-answer failures lack. [Issue #752](https://github.com/melian-agent/melian/issues/752) tracks the rule with a golden. Until then the design lens raises a stored answer under `contradicts-documented-decision` and `single-slot-overwrite`.

One name already breaks rule 5. Melian calls the comment it owns on a pull request the ledger, and `melian publish` edits that comment in place. It is a rendering of the stored rounds, and no decision reads it back, so only its name is wrong. The maintainer chose on 2026-12-11, in the coordinator's session, to rename it ("ledger rename") and not to exempt it. [Issue #751](https://github.com/melian-agent/melian/issues/751) tracks the rename, and the name is a known breach until it lands.

## What it costs

A reader does at each read what a writer would have done once: it lists a changeset's records and folds them. A changeset's records are small beside its working state, and a cache may hold the fold. Records grow with every round and are never trimmed by a write, so removing a closed changeset's records is a separate act, as [the store retention decision](2026-11-14-store-retention.md) has it for the state directory.

## Options not taken

- **Keep the stored answer and guard its writes.** It is what pull request #748 did, and its first guard was wrong on the day it was written.
- **Store both, and check one against the other.** Two copies of an answer disagree, and something must then say which is right. The records already do.
