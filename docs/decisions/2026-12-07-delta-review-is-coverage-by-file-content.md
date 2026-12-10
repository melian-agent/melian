# Delta review is coverage by file content

Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 1: coverage is a record per lens and changed file of the two tree entries it read, not a chain of reviewed ranges, and only a lens's latest record for a file covers it
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 2: a merge of `main` needs no rule of its own, since the moved merge base gives a file both sides touched a new base entry
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 4: a finding is touched when a tree entry of any path it cites differs, at the base or the head, from the entry at the last round that sighted, restated or refuted it
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 9: only a job that runs no head code decides what is unchanged, from `git ls-tree` and `git merge-base --all`, and a head with other than one merge base has no coverage
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), its proposals on a link across merges, which reads three sets, and on the chain running from the first reviewed head's merge base: no link is read, so neither applies
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), its proposal that a round takes the nearest reviewed head that is an ancestor: no ancestry is checked, so a rebase, squash or force push that keeps a file's content keeps its coverage, and a retarget is judged file by file
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), its key: the reviewed range keyed by commit SHA gives way to the covered file keyed by its two tree entries, below

Status: the maintainer said "delta by files go" on 2026-12-07, in the coordinator's session, to this design in outline, and "delta rules agree" on 2026-12-07, in the coordinator's session, to the five points below. The chain decision's rules 3, 5, 6, 7, 8 and 10 stand.

The five points, as the coordinator put them to him:

1. Only a lens's latest record for a file covers it, so a revert to content an earlier round read is read again.
2. A head with several merge bases gets no coverage and owes a full review.
3. A rebase or squash that keeps a file's content keeps its coverage.
4. A retarget is judged file by file: a file stays covered only when its content at both ends and its policy are unchanged under the new base.
5. The decision index is not part of the policy digest, for the design lens too. A finding that cites a decision goes back to its lens when that decision changes. The cost he was shown: a new decision on `main` that makes already-reviewed code non-conforming is not caught by a delta round.

The coordinator corrected the draft's key: a record stores the model that answered, and the gate checks it against the accepted list, as the maintainer ruled on 2026-12-06. The model is checked, not matched.

## Problem

The chain decision walks commit ranges from the merge base to the head. An attacking review of its first build's plan found the walk fragile. A merge of `main` needs three sets read. A rebase, a squash or a force push breaks the chain though no content changed. 73% of landings on `main` touch `docs/decisions`, which the design lens reads at base, so a merge of `main` broke the design lens's chain almost every time. [Issue #738](https://github.com/melian-agent/melian/issues/738) has a lens read each changed file's diff by tool, so Melian can know which files' diffs each lens read, and coverage can be a fact about a file's content.

## The rules

0. **Scope.** A record belongs to one changeset, and never covers a file in another.
1. **Coverage is by file content.** For each changed file git names two tree entries: path, mode and object at the merge base, and at the head. A lens covers a file when its latest record for the file read the whole diff between exactly those entries, at a level at or above the one now required, under the file's policy digest now. A round reads only what is owed. When a round sees a file under other entries than the lens's latest record, the earlier records are spent and never cover again. Example: a fix removes an `eval(input)` that round one reported, and a revert brings it back; round one's record does not cover the revert.
2. **A merge of `main` needs no rule of its own.** A file `main` did not touch keeps its entries and stays covered unless its digest changed. A file both sides touched has a new base entry, so it is owed. A clean merge with no shared files and no policy change owes nothing.
3. **A rewrite that keeps content keeps coverage.** No ancestry is checked.
4. **A retarget is judged like any other head**, file by file, under the new base's entries and policy.
5. **A finding carries while every path it cites is unchanged on both sides.** Melian keeps each cited path's base and head entries as they were at the last round that sighted, restated or refuted the finding. When one differs, the finding is changed, never gone: its own file is owed to its lens even where rule 1 counts it covered, and the chain decision's rule 3 applies. A finding that cites a decision goes back to its lens when that decision changes.
6. **Delivery.** A record covers a file only when the lens read every row of its diff through `read_diff`, none cut. A diff with no hunks is read once `read_diff` returns its one-line statement. The diff takes the base's attributes, never the head's.
7. **Only git decides what is unchanged, and only a job that runs no head code asks it.** A host that imports a record recomputes both entries from its own clone. A head with more than one merge base, or none, has no coverage.
8. **What voids coverage.** An injection-attempt finding spends every record for each file it names, for every lens. A change of the coverage version voids every record. A changed policy digest voids the file, by the chain decision's rule 5; the digest holds which lenses apply, the band, the standards, each held level's route and its prober tier's route, and each tier's accepted models, and leaves out the decision index. An edited lens and a new build void nothing.

## Built here, and owed

[Pull request #742](https://github.com/melian-agent/melian/pull/742) builds the store: `CoverageDocument`, the tree entries, the policy digest, the epochs that spend earlier records, the spend on an injection attempt, the cited entries of each finding, and `melian coverage`. No lens stages a record yet, so every file reads owed. The second pull request owes staging on delivery through `read_diff`, which needs [issue #738](https://github.com/melian-agent/melian/issues/738); the gate reading `owed`, which ends the chain decision's rule 7 interim; and rule 5 for a carried finding at review time.

The policy digest and the lens selection built here are provisional. Nothing reads them yet: no production code stages a record, and no round or gate consults coverage. The second pull request replaces both. Its digest hashes the whole resolved route and tier objects the review resolves. A record carries the hash of the file's diff rows as `read_diff` delivered them. Coverage takes the review's own `ChangeLenses` selection, keyed by scoped lens identity.

## The key

| Key | When it matches, Melian | Left out, and why |
| --- | --- | --- |
| Covered file: changeset, lens, base entry, head entry, level, policy digest, coverage version, model; only the lens's latest record for the file counts | does not hand the file to that lens again, when the level is at or above the one now required, the digest and version equal the reader's, and the route at the level accepts the model | Commit SHAs, so a rewrite that keeps content keeps coverage. Lens version and Melian's build, by the chain decision's rules 6 and 10. The round's ID. Line numbers. |

## What it costs

One changed line re-reads the file's whole diff for every lens that covers it, and sends that file's findings back to their lenses. A defect that needs an unchanged file and a changed one read together can go unseen, as under the chain. A change on `main` that makes a covered file wrong without touching it owes nothing; the merge group's CI catches what it can.
