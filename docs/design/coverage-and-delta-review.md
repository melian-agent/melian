# Coverage and delta review

Plan step 24. Not built, apart from one round key, `Revision.key`, which the earlier plan's build 0 landed in [pull request #215](https://github.com/melian-agent/melian/pull/215) and which stays. [The chain decision](../decisions/2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md) holds the maintainer's rulings of 2026-12-06 and marks what is still the coordinator's proposal; this page describes the design they give, and says "the coordinator proposes" wherever it states a proposal. It replaces the per-line ledger of [the coverage ledger decision](../decisions/2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md), whose rulings, file units, fork-head rule and policy-notice rule stand.

Problem: every new head gets a full round, and a full round rewords what it already said. Example: on [pull request #678](https://github.com/melian-agent/melian/pull/678), a fix to one test and two documents made a new head. A full round cost $25.94, reworded fourteen of the fifteen findings the maintainer had already read under new IDs, and put six items back in front of him.

Solution: coverage is a chain of reviewed ranges. A round reads only the range from the last reviewed head to the new one. A changeset is approved when an unbroken chain runs from the merge base to the head, each link reviewed under the policy that applies now, and every finding is settled.

## What a link records

A link is the range between two reviewed heads, never one commit, since a round reads the net diff. A line one commit adds and a later one removes needs no read. For each lens and each file, the link records:

- the from and to commit SHAs;
- the lens, and the level it ran at;
- the file's policy digest: everything that decides the gate for the file, which is its required level, which lenses apply, the standards each read, the route the base's policy assigns each lens, and the model policy, each tier's accepted models, `acceptOverridden` and thinking constraints;
- the version of the link algorithm, what "delivered" and "touched" mean, so a change to it breaks the link while an edited lens or a new Melian build does not. A link read by an older build still counts.

A link covers a file for a lens only when every hunk of that file's part of the link was delivered to that lens, in its prompt or through its reads. A hunk over the prompt cap stays a gap, and a file with a gap has no link for that lens, as the coverage ledger decision's ruling 6 and condition 3 still require. A lens that failed or stopped short on a file records no link for it, as [the budget decision](../decisions/2026-12-26-lens-budgets-and-a-budgets-end-counts-with-a-note.md) requires of a run that stopped short. The coordinator proposes, and has asked the maintainer, that the same lens then re-reads the file from its last link. While a `melian/injection-attempt` finding is unanswered, no run counts for any file, by [the planted-text decision](../decisions/2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md). The coordinator proposes that the record lives on the lens run's shared record, so a host and an Actions round read the same chain. A host importing a link verifies its ancestry and digest itself, from git and the base's policy, by the same ruling. Its key row, drafted in the decision, joins [the identity guideline](../guidelines/identity.md) with the first build.

## How a round finds and reads its link

The first round's link starts at the merge base, so it is a full round. The coordinator proposes that each later round takes the nearest reviewed head that is an ancestor of the new head and reads the link from it, and that each lens gets the link's hunks as the change under review and the rest of the pull request's diff as context within the prompt cap. The coordinator proposes that the chain runs from the merge base of the first reviewed head, and that a link across a merge accounts for the moved merge base, so the chain stays whole after a merge of `main`.

A merge of `main` brings commits that are not part of the changeset. Across a merge, the round re-reads the merge's own conflict resolution, as `git show --remerge-diff` prints it, and the pull request's own hunks in files `main` also touched. A clean merge with no shared files leaves nothing to re-read. The coordinator proposes how a link that spans merges is assembled: each merge's remerge diff; in shared files, the pull request's hunks from the new merge base; and in every other file, `git diff <from> <to>`.

## What breaks the chain

- **A policy change.** The gate needs the chain under the policy that applies now; where that is missing, a full review under that policy is owed. It is judged per file, by the maintainer's ruling of 2026-12-06: a file whose digest differs owes a full read from the merge base under that policy, and the other files keep their links. A committed route change breaks the chain for the files that lens reads, and so does tightening model acceptance; a failover inside the accepted set does not.
- **No reviewed ancestor.** If no reviewed head is an ancestor of the new head, after a rebase, squash or force push, the chain is broken and a full round is owed. When one still is, findings and reads carry only along links in the chain, so anything recorded on a head that is no longer an ancestor does not carry. This is the coordinator's proposal, and so is matching rewritten commits by `git patch-id` later.
- **A retarget.** It changes the base, not the SHAs, so the ancestor test still passes. The coverage ledger decision's void 1 still applies to it, so the chain is broken and a full round is owed under the new base's policy.

An edited lens and a new Melian build do not break the chain; only a bump of the link version does. The coordinator proposes dropping the earlier 1,000-line bound on a delta.

## Carried findings and reads

A finding whose code no later link touches carries to the new head with its ID, its verification and the maintainer's read: a dismissal, or an acknowledge read stored by finding ID. A link touches a finding when its diff changes the finding's location or any evidence location, or when today's trigger rule fires, for an `introduced` finding's hunk or an `affected` finding's proving hunks. A link that adds or removes a copy of a finding's snippet anywhere in its file touches it too, since the finding's ID includes which occurrence of that snippet it is: a second `eval(input)` added above a dismissed one would otherwise take the dismissed ID. Only a job that runs no head code computes this test, from git, by the maintainer's ruling of 2026-12-06. A record written by a job that runs head code never carries the answer, and a host that imports a link computes it again, which squares with the 2026-11-13 ruling that a forged record cannot claim a changed region is unchanged.

A touched finding is changed, never gone. Its lens must restate or refute it, and a restated finding needs a new read. A refutation goes to the verifier and is never a drop: it is stored as a verification on the carried claim, so a protected claim keeps its trust floor, and at a `verify: false` level it lowers nothing. A changed finding its lens leaves unaddressed goes to the verifier too. A finding a probe proved has its probe run again only when a link touches its cited lines.

A later build adds one more check, by the maintainer's direction of 2026-12-06: when a link touches code under an open request for changes, a review thread, the round checks whether that thread can now be resolved.

## What never carries

Probe proof and mutation evidence belong to the head they ran on. A carried finding keeps its sighting, not its proof.

## The last round before the queue

Once the chain is built, a full round is owed only when the chain is broken. Until the first build lands, the last round before the queue stays a full one, as `AGENTS.md` says, and that build changes `AGENTS.md`.

What this gives up: a defect that needs two links read together can go unseen. Each link's lenses see the rest of the diff as context, by the coordinator's proposal, the last link ends at the queued head, and the merge group's CI tests the merged result. A clean merge of `main` with no shared files re-reads nothing, so a break in meaning between the pull request and what `main` brought goes unread by any lens and is left to the merge group's CI; the maintainer chose that with "2 b".

## What is built first

The coordinator proposes two pull requests, and closing the three parked drafts, [#216](https://github.com/melian-agent/melian/pull/216), [#218](https://github.com/melian-agent/melian/pull/218) and [#220](https://github.com/melian-agent/melian/pull/220), unmerged, keeping their ideas rather than their code.

1. Host only. A lens run records its range and the files whose every hunk reached it. A round finds its link, reads it, and carries the other findings and reads by ID. The gate passes on an unbroken chain, and a broken chain runs a full round. Its tests include that tightening model acceptance breaks earlier links, and that a bumped link version does.
2. The `melian round` workflow builds its chain from the lens records on `melian/state`, so an Actions round reads only the link.
