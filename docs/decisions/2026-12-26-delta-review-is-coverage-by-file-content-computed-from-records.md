# STORAGE-27. Delta review is coverage by file content, computed from records

Delta review means a new push pays only for what is not yet reviewed. The delta is "any changed code that wasn't covered by the checks at the level configured for it", and "any series of reviews that together cover the full diff at the configured level for the files in the diff, are a valid review".

**What covers.** A lens covers a changed file when a record of the same changeset read the whole diff between exactly its base and head tree entries. A tree entry is git's mode and content hash for a file. The read must be at or above the required level, with an accepted model, under the file's current policy digest. For each lens the digest holds its name and folder, its band of levels, that file's standards (`Standards.forFiles`), its base route at each level, the prober's route where a level probes, and each tier's accepted models, `acceptOverridden` and reasoning level. It leaves out the decision index, so a new decision alone brings no file back.

A record counts only when a complete round of its own revision names it. A run that its token or tool budget ended covers the files it got whole. A run that reached its limit on findings is to count when it read every file it was meant to, with a note (decided, not built, [issue #919](https://github.com/melian-agent/melian/issues/919); [LENS-8](2026-12-26-lens-budgets-and-a-budgets-end-counts-with-a-note.md)). On `main` such a run covers nothing for a later round, by his ruling of 2026-12-13.

**What voids it.** Lens edits and new builds void nothing. A new coverage version voids every record. Evidence from mutation runs never carries, and no policy notice supplies any.

**A writer's local review counts on GitHub.** A record made on a writer's machine counts by the same rules as any other. [TRUST-25](2026-12-26-a-git-record-store-needs-writer-trust-written-out.md) says when the store is trusted. A pull request from anyone without write permission never relies on one. No record of a fork's head counts until a trusted host's key signs it, and fork heads record no coverage.

**Whose.** The same lens name can mean different files of instructions in different folders. Each is a variant. A lens's sightings and reads belong to its variant, by name and version, else by the digest at that file, else to every variant of the name.

**Merge bases.** A change with several, or with one that is not the revision's base, owes every file. A change with none is refused, exit 2.

**A missing record.** While any record of a changeset names another that the store lacks, no review of the changeset counts, and every file is owed. `melian coverage` names each one. When a record is gone for good, the way out is a full review without `--owed-from`, which does not read this answer.

**Planted text.** A lens reports text written to steer a reviewer as `melian/injection-attempt`. While such a report is unanswered, no review of that pull request counts, whichever files it opened. Every file is owed to every lens. A report counts in any record, one that no finished round names included. Deleting the text does not end this, and nor does a verifier that rejects the report. Two answers do:

- **A false alarm.** A dismissal as `false-positive` brings the earlier reviews back, while the lines it answered are untouched ([FINDING-20](2026-12-26-a-dismissal-holds-only-while-the-lines-it-cites-are-untouched.md)). No other kind does. A dismissal of another kind says the text was real, and outweighs a false alarm unless a later one replaced it.
- **Real, and gone (decided, not built, [issue #916](https://github.com/melian-agent/melian/issues/916)).** A person closes the report at a named revision. From then on only reviews at that revision, or at one that descends from it, count. A new report starts it again. Until then nothing answers a real report, and its pull request is read whole at every round.

The answer says why every file is owed, and names the command that ends it. That command, `melian dismiss`, reaches only a report the latest review on that machine holds, and writes to no `git:` store ([issue #925](https://github.com/melian-agent/melian/issues/925)). A lens record older than payload v4, or one with no revision, holds a report that no dismissal can match.

The same rule is to hold a review's own verdict and status, on GitHub and on a host: not reviewed until a person answers, whatever the verifier says (decided, not built, [issue #915](https://github.com/melian-agent/melian/issues/915)).

**A fallen report's debt.** [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md).

Why: Every fix pass cost a full round ($25.94 on [PR #678](https://github.com/melian-agent/melian/pull/678)). A maintainer who reviewed locally should not pay twice.

Decided: maintainer 2026-10-23 and 2026-10-24 (delta and series; the budget part relayed), 2026-12-06 ("1 yes. 2 b, 3 yes"), 2026-12-07 ("delta by files go"; the decision index left out), 2026-12-11, 2026-12-12 ("void for good", which 2026-12-26 replaces, "count it"; merge bases, [issue #775](https://github.com/melian-agent/melian/issues/775)), 2026-12-13 (capped run, which 2026-12-26 narrows), 2026-12-26 ("791 simple rule", "Planted text always waits"), all (cs); per-file standards, lens variants, complete rounds, the detail of "791 simple rule", and a missing record (2026-12-25, issues [#905](https://github.com/melian-agent/melian/issues/905) and [#930](https://github.com/melian-agent/melian/issues/930), not a ruling) coordinator; that a report no dismissal can match stays unanswered builder, agreed by the coordinator 2026-12-25

State: the reader is built and `--owed-from` acts on it ([STORAGE-32](2026-12-26-an-owed-only-round-acts-on-the-answer-it-rebuilt.md)); `melian round` does not yet ([issue #806](https://github.com/melian-agent/melian/issues/806))

Serves: [promise 1, 7, 8, 13, 16](../promises.md).
