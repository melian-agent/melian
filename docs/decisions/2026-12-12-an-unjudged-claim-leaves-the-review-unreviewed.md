# An unjudged claim leaves the review unreviewed

Amends: [the verification pass](2026-10-04-verification-pass.md), the advisory cap on a lens finding no verifier judged
Amends: [resolution per sighting](2026-11-07-resolution-per-sighting.md), the unjudged cap
Amends: [a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), the advisory cap's first case, a finding the round asked its verifier about

Status: the maintainer's ruling, given on 2026-12-12 in the coordinator's session and recorded on [issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7650761091): the rule holds for every review that ran its verifier, the host's included. Keeping the cap for a report the verifier was not asked about is the builder's reading, below, and awaits the maintainer.

Problem: a lens finding the verifier was asked about, and left unjudged, was capped at advisory. The review then passed on a claim nobody judged. Example: a lens reports a P1 at `careful`, the verifier's conversation settles without a verdict on one of its claims, and the round reads `findings` with the P1 as advisory. A round that reviews only what is owed, as [issue #775](https://github.com/melian-agent/melian/issues/775) plans, cannot pass on such a claim, or skipping a lens and failing to judge would read the same as reviewing.

Rule: in a review that ran its verifier, a live lens report the verifier owed a judgement and no verifier judged makes the verdict not reviewed. The verifier's check fails, naming each finding it left unjudged, and the report resolves at its own severity, with no cap. The rule sits in core's adjudication, so the host's review, a recorded round's reader and every other caller decide it alike. A dismissed finding owes nothing. A review that ran no verifier is unchanged.

A report the verifier was not asked about was never owed a judgement, such as one whose lens ran only at levels that do not verify, `quick` by default. It keeps the advisory cap and leaves the review reviewed, as before. The cap says no verifier judgement counted toward the report, which holds for a verdict stored before this rule as for one stored after it. A report the verifier was asked about owes a judgement whatever its level, such as a `quick` finding escalation kept. The host records the report IDs of every claim its verify phase sent a verifier, none when the verifier never started, and the reader takes the same set from the round's records, so both owe a judgement for the same reports. A finding the verifier was asked about under any of its report IDs stays owed, so a dismissal that hands a merged defect to another of its reports does not cap the one left unjudged. The reader caps a report it was not asked about only when its lens ran only at levels that do not verify. That is the second case of the advisory cap in [the shared-dismissal decision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md#the-advisory-cap), which still stands; its first case, a finding the round asked its verifier about, now owes a judgement instead of a cap. A finding the host's dismissal kept from its verifier then blocks on a reader that cannot apply the dismissal, as it would on the host were it live; a reader may be stricter than the host, never laxer.

Why: a verdict states what was reviewed. A claim the review set out to judge and did not is a part it did not review, and the cap hid that as a lower severity. Reading `quick` findings as unreviewed instead would make every review with one not reviewed, which the plan did not ask for.

## The stored shapes that go with it

These follow [the plan on issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7649857165), points 4, 8 and 9.

- A verifier that settles with a claim unjudged is asked once more in the same conversation. A claim still unjudged fails the verifier's check with cause `unjudged`, and the shared record keeps that cause as the code `unjudged`, added to `recordCodes`. A reader of a record written before the code still reads it, since the set only grew.
- A check record's skip cause adds `triage`, which a lens triage skipped now carries, and `covered`, for a lens a verified plan says owes nothing. `TierAccount` allows a `covered` skip only for a lens the caller's verified plan names; nothing passes a plan until the plan job lands.
- A round record's payload moves to version 2: `v: 2` and `relied`, the sorted IDs of earlier records the round relied on, kept apart from `read`. A payload with no version is version 1 and relied on nothing. The relay checks only that `relied` holds record IDs.

The round's account carries a filled skip without its cause, so the relay cannot yet tell a `covered` skip from another. Carrying it needs a new account version, left to the pull request that adds the plan job.
