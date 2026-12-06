# Delta review is a chain of reviewed ranges

Amends: [the coverage ledger decision](2026-10-23-coverage-ledger-and-delta-review.md), its per-line ledger `melian.coverage`, the line map and carry between heads, coverage conditions 1 to 4 as conditions on lines, voids 1 and 3 for a merge of `main`, voids 2, 4 and 9, void 5's lens-version clause, and its closing paragraph on the last round before the queue; its rulings, file units, fork heads, policy notices, and the rule that mutation evidence never carries stand
Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), "A shared dismissal holds only for a round at the revision it was made at" and the accepted cost that a push leaves the finding live: a read now carries while no later link touches the lines its finding cites
Amends: [the shared record decision](2026-11-13-shared-record-behind-a-store-port.md), rule 8's line mapping and rule 9's "The coverage ledger comes from which records cover which lines": the chain comes from which lens records cover which ranges and files

Status: ruled in part by the maintainer on 2026-12-06, in the coordinator's session. To the coordinator's three numbered choices he answered "1 yes. 2 b, 3 yes". Choice 1 was coverage as a chain of reviewed ranges keyed by commit SHA, in place of the per-line ledger. Choice 2 was what a round re-reads after a merge of `main`: (a) the merge's conflict resolution alone, or (b) that and the pull request's own hunks in files `main` also touched. Choice 3 was that the maintainer's read of a finding carries forward while no later link touches the lines it cites. Every section marked **Proposal** is the coordinator's, for the maintainer to rule on, and so are the Amends scopes that rest on one.

## Problem

Every new head gets a full round, and a full round rewords what it already said. On [pull request #678](https://github.com/melian-agent/melian/pull/678), a fix to one test and two documents made a new head. A full round on it cost $25.94. It reworded fourteen of the fifteen findings the maintainer had already read, under new IDs, and put six items back in front of him.

[The coverage ledger decision](2026-10-23-coverage-ledger-and-delta-review.md) answered this with a per-line ledger, carried between heads by git's line map. It was never built. Three draft pull requests hold partial work: [#216](https://github.com/melian-agent/melian/pull/216), [#218](https://github.com/melian-agent/melian/pull/218) and [#220](https://github.com/melian-agent/melian/pull/220), about 9,600 changed lines.

The maintainer asked: "explain why not just ensure that all commits in a changeset were reviewed, rather than per line?"

## The rule (ruled)

1. **Coverage is a chain of reviewed ranges.** A link is the range between two reviewed heads, not one commit: a round reads the net diff from one head to the next. A changeset is approved when an unbroken chain runs from the merge base to the head, base to H1 to H2 to head. Each link must be reviewed at the level and policy its files require, and every finding must be settled. The coordinator's reasoning: if commit 2 adds a line and commit 4 removes it, nobody read the line, and nothing is lost. A SHA fixes the exact content read, so it is the strongest key. The ledger's three jobs need no lines. A lens that stops short misses files, so each link is recorded per lens and per file. Each file has its own level and policy, so the link records them. Whether a later change touched a finding's code is a question git answers about the link's diff.
2. **After a merge of `main`, a round re-reads two things.** One is the merge's own conflict resolution, as `git show --remerge-diff` prints it. The other is the pull request's own hunks in files `main` also touched. The commits `main` brings are not part of the changeset. A clean merge with no shared files leaves nothing to re-read.
3. **The maintainer's read carries forward.** His read of a finding holds while no later link touches the lines the finding cites. When one does, the finding is changed, never gone: its lens must restate or refute it, and a restated finding needs a new read.

## Proposal: how the chain is read

- A link across merges reads three sets. It reads each merge's remerge diff. In files `main` also touched, it reads the pull request's hunks from the new merge base to the new head. In every other file, it reads `git diff <from> <to>`. Each lens also gets the rest of the pull request's diff as context, within the prompt cap.
- A tighter policy breaks the chain for the files it covers: a higher required level, a lens that newly applies, or changed standards. A changed lens version, or Melian's code version, does not.
- A rebase, squash, force push or retarget breaks the chain, so the next round is a full one. Matching rewritten commits by `git patch-id` comes later, if at all.
- A lens that failed, stopped short, or met a `melian/injection-attempt` finding in a file records no link for that file. This keeps [the budget decision](2026-11-29-a-budget-end-counts-with-a-note.md)'s rule that a run that stopped short covers nothing.
- Probe proof and mutation evidence never carry. They belong to the head they ran on.
- Void 9's 1,000-line bound goes: a link as large as the diff costs a full round anyway.

## Proposal: the key

The guideline's row, for [the identity guideline](../guidelines/identity.md#the-keys-melian-has) once built:

| Key | Built in | When it matches, Melian | Left out, and why |
| --- | --- | --- | --- |
| Reviewed range: from SHA, to SHA, lens, file, level, policy digest | Not built; taken from the lens run's request and payload | does not read the file again for that lens over that range, and counts the link in the chain, when the level is at or above the one now required and the digest equals the file's now | Lens version and Melian's code version, so a reworded lens or a new build keeps the chain. The model and route that answered, which are outputs. Line numbers, since the SHAs fix the content. The round's ID, so two rounds over one range are one link. The digest holds only what the file's lenses run under: the required level, whether each lens applies, and the standards it read, so another change to `melian.yaml` breaks nothing |

The from and to sides are commit SHAs, never branch names. A renamed file is keyed under both paths.

## Proposal: the parked drafts

Close all three unmerged. `main` has moved through step 46's shared records, so keep ideas, not code. From [#218](https://github.com/melian-agent/melian/pull/218): the carry, where a finding on untouched lines keeps its ID and verification and one on changed lines goes back to its lens; a prompt that names each file's modes, kinds and binary flag; and `readRevisionLink`. From [#216](https://github.com/melian-agent/melian/pull/216): write the record after the verdict, so a repeat review attaches. From [#220](https://github.com/melian-agent/melian/pull/220): name the covering rounds in the published body.

## Proposal: what is built first

1. One pull request, host only. A lens run records its range and the files it finished. A round finds the last reviewed head on the branch, reads the link, and carries the other findings and reads by ID. The gate passes on an unbroken chain. A broken chain runs a full round.
2. A second pull request. The `melian round` workflow builds its chain from the lens records on `melian/state`, so an Actions round reads only the link.

## What it costs

A defect that needs two links read together can go unseen. Three things limit that: each link's lenses see the rest of the diff as context, the last link ends at the queued head, and the merge group's CI tests the merged result.

**Proposal:** replace the rule in `AGENTS.md`'s Converging section, "Until delta re-review exists, the last round before the queue is a full one", with "The last round before the queue ends the chain at the head being queued. A full round is owed only when the chain is broken." What this gives up is the resampling: lenses sample, and a full round reads again what a link already read.

## Options not taken

- **The per-line ledger.** It needed a line map, a carry and eleven voids.
- **Every commit reviewed on its own.** A round reads a net diff, and a commit a later one undid needs no read.
- **The conflict resolution alone after a merge** (option 2a). It misses the pull request's code in a file `main` changed underneath it.
- **Patch-ID matching now.** It keeps a chain across a rebase, at the cost of a second identity for a link. Later, if rebases prove common.
