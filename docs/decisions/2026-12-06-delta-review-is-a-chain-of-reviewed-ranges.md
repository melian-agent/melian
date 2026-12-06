# Delta review is a chain of reviewed ranges

Amends: [the coverage ledger decision](2026-10-23-coverage-ledger-and-delta-review.md), its per-line ledger `melian.coverage`, the line map and carry between heads, though not the carry's rule that a refuted or unaddressed changed finding goes to the verifier, coverage conditions 1, 2 and 4 as conditions on lines, voids 1 and 3 for a merge of `main`, voids 2, 4 and 9, void 5's lens-version clause, and its closing paragraph on the last round before the queue; its rulings, ruling 6 and condition 3 on delivery included, file units, fork heads, policy notices, and the rule that mutation evidence never carries stand
Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), its Decision section's rule that a dismissal holds only at its own revision and ends once a round is written at another, with the frontier test `RecordedRound` applies to see that end; its reader that needs "no hunks from another revision, no git and no memory"; its guarantee that "the reader never keeps a dismissal that any host would reopen", so "it is never looser than any host"; the accepted cost that a push leaves the finding live; and its "What goes" section, whose memory across revisions the touch test brings back: a read now carries while no later link touches the code its finding cites
Amends: [the shared record decision](2026-11-13-shared-record-behind-a-store-port.md), rule 8's "It recomputes the line mapping and the voids from git", rule 9's "The coverage ledger comes from which records cover which lines", and the lens payload's delivery evidence by line, "the lines the lens received in its prompt and through `read_file` and `search`": a lens record carries the files whose every hunk reached it, and the chain comes from which lens records cover which ranges and files
Amends: [the decision that a lens run is the model and level that ran](2026-11-08-lens-run-identity.md), "A review under a plan that resolves to other models or thinking still runs the lens again", for a file a link already covers: the file is read again only when the route the base's policy assigns the lens, or the models it accepts, changed, and not for a failover inside the accepted set or a route the base's policy does not set
Amends: [the decision that request keys hold Melian's whole install](2026-11-20-keys-hold-installed-packages.md), for the reviewed range alone: a link's key holds a link version and not Melian's build or install, so a new build keeps the chain

Status: ruled by the maintainer on 2026-12-06, in the coordinator's session, in two answers. Nothing of it is built. The one round key the earlier plan's build 0 landed, in [pull request #215](https://github.com/melian-agent/melian/pull/215), stays.

The coordinator first put three numbered choices, and the maintainer answered "1 yes. 2 b, 3 yes". Choice 1 was coverage as a chain of reviewed ranges keyed by commit SHA, in place of the per-line ledger. Choice 2 was what a round re-reads after a merge of `main`: (a) the merge's conflict resolution alone, or (b) that and the pull request's own hunks in files `main` also touched. Choice 3 was that the maintainer's read of a finding carries forward while no later link touches the lines it cites.

The coordinator then put six questions from this draft: (1) do acknowledge reads carry, stored by finding ID; (2) what counts as touching a finding; (3) how strict the policy match on a link is; (4) does an edited lens keep the chain; (5) is a full round still owed before the queue; (6) is a probe-proved finding re-proved at each head. The maintainer answered:

> 1. agree
> 2. agree -- also in the future, if we have any open requests for changes, the touch of the code should trigger to see if we can now resolve the thread. so consider that in the design.
> 3. whatever controls the gate, would need the full chain at the same policy that applies. if that's missing, then a full review at the policy would be required.
> 4. agree
> 5. agree
> 6. agree

The coordinator then put four of its own proposals to him: "a policy change judged per file; the 'untouched' test computed only by a job that runs no head code; a committed route change breaking the chain for that lens's files; a new Melian build not breaking it." He answered "delta proposals agree". Rules 5, 9 and 10 below record them.

The sections headed **The coordinator's** are not rulings. The maintainer was shown them and has not overturned them.

## Problem

Every new head gets a full round, and a full round rewords what it already said. On [pull request #678](https://github.com/melian-agent/melian/pull/678), a fix to one test and two documents made a new head. A full round on it cost $25.94. It reworded fourteen of the fifteen findings the maintainer had already read, under new IDs, and put six items back in front of him.

[The coverage ledger decision](2026-10-23-coverage-ledger-and-delta-review.md) answered this with a per-line ledger, carried between heads by git's line map. It was never built. Three draft pull requests hold partial work: [#216](https://github.com/melian-agent/melian/pull/216), [#218](https://github.com/melian-agent/melian/pull/218) and [#220](https://github.com/melian-agent/melian/pull/220), about 9,600 changed lines.

The maintainer asked: "explain why not just ensure that all commits in a changeset were reviewed, rather than per line?"

## The rule

1. **Coverage is a chain of reviewed ranges.** A link is the range between two reviewed heads, not one commit: a round reads the net diff from one head to the next. A changeset is approved when an unbroken chain runs from the merge base to the head, base to H1 to H2 to head, and every finding is settled. The coordinator's reasoning: if commit 2 adds a line and commit 4 removes it, nobody read the line, and nothing is lost. A SHA fixes the exact content read, so it is the strongest key. A lens that stops short misses files, so each link is recorded per lens and per file, with the level each lens ran at. A link covers a file for a lens only when every hunk of that file's part of the link was delivered to that lens, in its prompt or through its reads. A hunk over the prompt cap stays a gap, and a file with a gap has no link for that lens. This keeps the coverage ledger decision's ruling 6 and its condition 3. Whether a later change touched a finding's code is a question git answers about the link's diff.
2. **After a merge of `main`, a round re-reads two things.** One is the merge's own conflict resolution, as `git show --remerge-diff` prints it. The other is the pull request's own hunks in files `main` also touched. The commits `main` brings are not part of the changeset. A clean merge with no shared files leaves nothing to re-read.
3. **The maintainer's read carries forward.** A dismissal, and an acknowledge read stored by finding ID, holds while no later link touches the finding's code. When one does, the finding is changed, never gone: its lens must restate or refute it, and a restated finding needs a new read. A refutation goes to the verifier and is never a drop: it is stored as a verification on the carried claim, so a protected claim keeps its trust floor, and at a `verify: false` level it lowers nothing. A changed finding its lens leaves unaddressed goes to the verifier too. Both rules are the coverage ledger decision's, kept.
4. **What touches a finding.** A link touches a finding when its diff changes the finding's own location or any of its evidence locations, or when today's trigger rule fires: the hunk an `introduced` finding sits in, or a proving hunk of an `affected` one, changed.
5. **The chain holds at the policy that applies now.** In the maintainer's words, "whatever controls the gate, would need the full chain at the same policy that applies. if that's missing, then a full review at the policy would be required." It is judged per file, by his later "delta proposals agree": each link holds a per-file policy digest, and a file whose digest differs from the one it has now owes a full read from the merge base under that policy, while the other files keep their links. The digest holds everything that decides the gate for the file: the required level, which lenses apply, the standards each read, the route the base's policy assigns each lens, and the model policy, meaning each tier's accepted models, `acceptOverridden` and thinking constraints. So a committed route change breaks the chain for the files that lens reads, and so does tightening model acceptance. A failover inside the accepted set does not. A merge of `main` that changes the base's policy is judged the same way.
6. **An edited lens keeps the chain.** A change to a lens's version does not break a link.
7. **No full round before the queue.** A full round is owed only when the chain is broken. This takes effect when the first build lands. Until then, `AGENTS.md`'s "Until delta re-review exists, the last round before the queue is a full one" stays true, and the pull request that builds the chain changes it.
8. **Proof stays at its head, and is re-proved only when touched.** A finding a probe proved keeps its sighting across links. Its probe runs again only when a link touches the finding's cited lines. Mutation evidence never carries, as the coverage ledger decision already holds.
9. **Only a job that runs no head code decides a touch.** Whether a later link touched a finding's code is computed from git, only by a job that runs no head code. A record written by a job that runs head code never carries that answer. A host that imports a link recomputes it, and verifies the link's ancestry and digest itself. This squares with the shared record decision's rule 9, which the maintainer ruled on 2026-11-13: a head's job relays the judgement alone, so a forged record cannot claim a changed region is unchanged.
10. **A new Melian build keeps the chain.** Only a bump of the link version breaks it. The link version covers what "delivered" and "touched" mean.

**What still voids a link.** A lens that failed or stopped short on a file records no link for it, by condition 3 and [the budget decision](2026-11-29-a-budget-end-counts-with-a-note.md). The coverage ledger decision's void 10 stands unamended: a `melian/injection-attempt` finding in a file voids that file for every lens until a round reads it afresh, and under the chain that read runs from the merge base.

**For a later build.** When a link touches code under an open request for changes, a review thread, the round checks whether the thread can now be resolved. This is the maintainer's direction under question 2; nothing in the first build owes it.

## The coordinator's proposals

- A link across merges reads three sets: each merge's remerge diff; in files `main` also touched, the pull request's hunks from the new merge base to the new head; and in every other file, `git diff <from> <to>`. Each lens also gets the rest of the pull request's diff as context, within the prompt cap.
- The chain runs from the merge base of the first reviewed head. A link across a merge accounts for the moved merge base, as rule 2 reads it, so rule 1 can be met after a merge of `main`.
- A round takes the nearest reviewed head that is an ancestor of the new head. If none is, the chain is broken and a full round is owed. Findings and reads carry only along links in the chain, so anything recorded on a head that is no longer an ancestor, after a rebase, squash or force push, does not carry. A retarget changes the base, not the SHAs, so the ancestor test still passes; but void 1 still applies to a retarget, so the chain is broken and a full round is owed under the new base's policy. Matching rewritten commits by `git patch-id` comes later, if at all.
- A lens that failed or stopped short on a file re-reads that file from its last link, and no other lens does. The maintainer has been asked and has not answered.
- Void 9's 1,000-line bound goes: a link as large as the diff costs a full round anyway.
- Close the three parked drafts unmerged. `main` has moved through step 46's shared records, so keep ideas, not code. From [#218](https://github.com/melian-agent/melian/pull/218): the carry, where a finding on untouched lines keeps its ID and verification and one on changed lines goes back to its lens; a prompt that names each file's modes, kinds and binary flag; and `readRevisionLink`. From [#216](https://github.com/melian-agent/melian/pull/216): write the record after the verdict, so a repeat review attaches. From [#220](https://github.com/melian-agent/melian/pull/220): name the covering rounds in the published body.
- Build in two pull requests. First, host only: a lens run records its range and the files whose every hunk reached it; a round takes the nearest reviewed head that is an ancestor of the new head, reads the link, and carries the other findings and reads by ID; the gate passes on an unbroken chain, and a broken one runs a full round. Its tests include that tightening model acceptance breaks earlier links, and that a bumped link version does. Second: the `melian round` workflow builds its chain from the lens records on `melian/state`, so an Actions round reads only the link.

## The key

Drafted for [the identity guideline](../guidelines/identity.md#the-keys-melian-has), which the first build updates. The per-file digest is rule 5's, and the link version rule 10's, as the coverage ledger decision required an algorithm version on each of its records:

| Key | Built in | When it matches, Melian | Left out, and why |
| --- | --- | --- | --- |
| Reviewed range: from SHA, to SHA, lens, file, level, policy digest, link version | Not built; taken from the lens run's request and payload | does not read the file again for that lens over that range, and counts the link in the chain, when the level is at or above the one now required, the digest equals the file's now, and the link version equals the reader's | Lens version, by rule 6, so a reworded lens keeps the chain. Melian's build and install, by rule 10, so a new build keeps the chain; the link version alone covers what "delivered" and "touched" mean, so a change to either breaks the link. The model that answered, which is an output; the route the base's policy assigned and the model policy it had to meet are in the digest, so a failover inside the accepted set keeps the link. Line numbers, since the SHAs fix the content. The round's ID, so two rounds over one range are one link. Any policy that does not decide the gate for the file, by rule 5, including a route a preference file or `--model` sets |

The from and to sides are commit SHAs, never branch names. A renamed file is keyed under both paths.

## What it costs

A defect that needs two links read together can go unseen. Three things limit that: each link's lenses see the rest of the diff as context, the last link ends at the queued head, and the merge group's CI tests the merged result. A clean merge of `main` with no shared files re-reads nothing, so a break in meaning between the pull request and what `main` brought goes unread by any lens and is left to the merge group's CI; the maintainer chose that with "2 b". By rule 10, a link read by an older build still counts. What rule 7 gives up is the resampling: lenses sample, and a full round reads again what a link already read.

## Options not taken

- **The per-line ledger.** It needed a line map, a carry and eleven voids.
- **Every commit reviewed on its own.** A round reads a net diff, and a commit a later one undid needs no read.
- **The conflict resolution alone after a merge** (option 2a). It misses the pull request's code in a file `main` changed underneath it.
- **Patch-ID matching now.** It keeps a chain across a rebase, at the cost of a second identity for a link. Later, if rebases prove common.
