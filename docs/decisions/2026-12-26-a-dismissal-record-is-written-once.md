# STORAGE-25. A dismissal record is written once, by reference to what it answers

**Writing one.** `melian dismiss --records <store>` writes one record, all or nothing. It lists the store, then writes inside the commit that records the dismissal, or fails with `storeFailed`. It refuses unless the base writes `trust.writers: true`. With no store there is no record, and the dismissal stays on that host. Every field comes from what `melian dismiss` stored. A dismissal stored before version 11 of the findings document holds no copy of the finding as it was dismissed, so it gets no record. A person ends a dismissal early only by a `withdrawal` record.

**Reading one.**

- A version 1 record, or one with no `frontier`, applies nowhere.
- A reader never carries a dismissal to a restatement ([FINDING-11](2026-12-26-a-dismissal-carries-to-a-restatement-only-on-facts.md)).
- A record filed under another finding's ID makes `RecordedRound` read the round as not reviewed. The coverage reader skips such a record instead.
- A lens's finding that no verifier judged is capped at advisory only when every report of it came from a level that asks no verifier, by the lenses of the policy commit. If the round asked its verifier and got no answer, the round is not reviewed. Any other keeps its own severity.
- A review reads its dismissals once. One replaced during the final judgement waits for the next review.

**Version 2, today.** It requires `--kind`. It copies the dismissed sighting with its `cited` and `mitigating` entries, and names in `frontier` every round the store listed. Without a coverage answer it holds only for a round at its own revision. It ends once a round that `frontier` does not name reviewed another revision. At its own revision, each such round's report must cite only lines inside the dismissed ones and meet its trigger. A round or record that cannot be found leaves the finding live. One replaces another only on equal `cited`. In the coverage reader, one of the two must also have answered every line the other did. Two hosts' dismissals both stand.

**Across a push, for a round with a basis (decided, not built, [issue #861](https://github.com/melian-agent/melian/issues/861)).** `melian findings` is to keep a dismissal by the same rule as the review: while the code it answered is unchanged.

**Version 3 (decided, not built, [issue #889](https://github.com/melian-agent/melian/issues/889)).** A dismissal is to name the finding and the round that reported it, and copy nothing, so `melian dismiss` needs no local review. It is to hold so:

- **Across a push.** A version 3 dismissal holds while the lines it answered are untouched, for every round, a full one included. This lifts the ruling of 2026-11-20 for version 3 alone.
- **After an edit elsewhere in a cited file.** A dismissal made while the report stood holds while the lines it answered are untouched, once the same lens has read the finding again and says nothing. The test is [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md)'s: a finished, whole read of the finding's file, in a round whose commit holds every file the finding cites as it is now. A read made before the edit does not count.

Why: Exporting again rebuilt `supersedes` from a stale host, and brought back a replaced dismissal ([PR #551](https://github.com/melian-agent/melian/pull/551)). A dismissal on one host left a finding blocking on another.

Decided: maintainer, all (cs): 2026-11-18 ([issue #395](https://github.com/melian-agent/melian/issues/395), all or nothing; [issue #481](https://github.com/melian-agent/melian/issues/481), dismissals read once), 2026-11-20 ([PR #575](https://github.com/melian-agent/melian/pull/575), own revision only), 2026-11-21 ([PR #575](https://github.com/melian-agent/melian/pull/575), the unverified cap) and 2026-12-12 ([issue #775](https://github.com/melian-agent/melian/issues/775), a finding the verifier was asked about), 2026-12-11 ("reader decides", "present state only"), 2026-12-21 ("889 dismiss by reference"), 2026-12-24 ("861 findings follow review"), 2026-12-26 ("889 reread keeps it"; version 3 across a push); what a record holds, refusing a misfiled one, write once, and that a reread is [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md)'s one test, coordinator, not rulings

State: version 2 is built; `withdrawal`, version 3 and what [issue #861](https://github.com/melian-agent/melian/issues/861) adds are not

Serves: [promise 4, 5](../promises.md).
