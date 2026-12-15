# A comparison against a recorded round is a log of a person's acts

Status: the coordinator's design for [issue #825](https://github.com/melian-agent/melian/issues/825), [revised after an independent review](https://github.com/melian-agent/melian/issues/825#issuecomment-7725329555). The maintainer ruled "825 small" on 2026-12-16, in the coordinator's session, which [the coordinator recorded on the issue](https://github.com/melian-agent/melian/issues/825#issuecomment-7751535671). That ruling took the design's answers to its three questions. The coordinator, not the maintainer, chose the shape below.

## Problem

`melian compare` matches another reviewer's findings against a round of Melian's review that the clone stores. A round that the `melian round` workflow or a cloud session ran lives only in the shared records, so the clone has nothing to compare against.

Example: the records of [pull request #804](https://github.com/melian-agent/melian/pull/804)'s rounds sit on `melian/state`, but the maintainer's clone ran none of them. A comparison record for #804 needed a fresh round, at $35 to $55.

A comparison holds a reviewer's text and the maintainer's notes, so it cannot be a shared record, by [the decision that a shared record carries no outside text](2026-11-16-shared-records-carry-no-outside-text.md). So it is kept in the clone.

The obvious place to keep it was the existing `melian.comparisons` document, keyed by the round record's ID. The review showed two problems:

- `RoundReader` and `RoundWriter.preserve` take every key in that document for a local round, so a record's ID would create a round no review ran.
- `compare stats` counts each entry from the matches stored when it was last written. Those can be stale once a dismissal is shared.

## Rule

1. **A document of its own.** A comparison against a round read from shared records lives in `melian.record-comparisons`, in the changeset's storage file, beside `melian.comparisons`. No reader of the local documents reads it.
2. **Records kept in the clone.** The document holds the person's acts: each import of a reviewer's findings and each judgement, under the round record's ID, with the round's base and head. Each act is appended once and never edited or removed. A re-import or a new judgement is a new act.
3. **Nothing derived is stored.** The comparison is folded from the acts and the round's verdict each time it is read, with today's `Comparison` methods. So no verdict, site match or list of Melian's findings is stored, and a shared dismissal changes the next read.
4. **Order comes from the acts.** Acts fold in the order of their `at`, then their canonical bytes, never their place in the array. An act the comparison cannot take under the verdict of the read is set aside and named.
5. **One comparison per revision.** The writer refuses a round whose revision the storage already compares, against a round the clone reviewed itself or another round read from records. So one round never weighs twice. The refusal sits inside the writer's commit.

## What it gives up

- **A writer that checks the act against the comparison then.** A judgement that a later verdict no longer fits is set aside on that read, not refused, since the verdict can change after the act is written.
- **The opposite refusal, in its own commit.** A local `melian compare` that refuses a revision already compared from records reads the new document outside the local writer's commit. The reason: `packages/pipeline/src/compare.ts` is in the recorded code hashes of the adjudication and the lens, and editing it would make every lens run and every adjudication run again once. That refusal arrives with the `compare --records` command.
- **A shared comparison.** Two clones keep two logs.

## What changes

`melian coverage --records git:<remote>` also refuses a remote whose URL names another GitHub repository than `origin`'s. A fork's or a mirror's `melian/state` is written by that repository's writers, whom the clone's `trust.writers` does not cover. A remote that is a path names no repository, and is read as before.
