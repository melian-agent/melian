# A file's policy digest names the standards that apply to that file

Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 5's "the standards each read"

Status: the coordinator's answer of 2026-12-12 on [issue #770](https://github.com/melian-agent/melian/issues/770), in its message to the builder's session. It rests on the maintainer's rulings of 2026-12-06 and 2026-12-07, in the coordinator's session, that a policy change is judged per file.

Choice:

1. A file's policy digest hashes, for each lens, the standards that apply to that file alone: `Standards.forFiles` for its own paths.
2. A file is stamped with a digest only when the review's standards are the ones its policy vouches for, `standards.trustedBy(policy)`. Otherwise every file of the review states `policy: null`, and stays owed.

Why: a lens run that covers `src/a.ts` and `services/pay/b.ts` reads the union of both files' standards, so `services/pay/AGENTS.md` sits in its instructions for both. Were `src/a.ts`'s digest to hash that union, a change to the payments standard would make `src/a.ts` owed again, though no rule that applies to it changed. That contradicts judging a policy change per file. Hashing each file's own standards keeps `src/a.ts` covered.

What this gives up: the stamp on `src/a.ts` does not say that the run also had the payments standard in its instructions. A review whose finding on `src/a.ts` leaned on that standard keeps its coverage after the standard changes.

The trust guard closes a path only the library API has. The CLI loads standards from the policy's own revision, or gives no digest at all to a review under a working-tree policy. A caller of `reviewChangeset` can pass standards from another commit, which the lens instructions quote as untrusted, and a digest of them would equal a trusted reading's whenever the two commits hold the same sections.
