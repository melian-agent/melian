# An unjudged claim leaves the review unreviewed

Amends: [the verification pass](2026-10-04-verification-pass.md), the advisory cap on a lens finding no verifier judged
Amends: [resolution per sighting](2026-11-07-resolution-per-sighting.md), the unjudged cap

Status: the maintainer's ruling, given on 2026-12-12 in the coordinator's session and recorded on [issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7650761091): the rule holds for every review that ran its verifier, the host's included. Keeping the cap for levels that do not verify is the builder's reading, below, and awaits the maintainer.

Problem: a lens finding the verifier was asked about, and left unjudged, was capped at advisory. The review then passed on a claim nobody judged. Example: a lens reports a P1 at `careful`, the verifier's conversation settles without a verdict on one of its claims, and the round reads `findings` with the P1 as advisory. A round that reviews only what is owed, as [issue #775](https://github.com/melian-agent/melian/issues/775) plans, cannot pass on such a claim, or skipping a lens and failing to judge would read the same as reviewing.

Rule: in a review that ran its verifier, a live lens report the verifier owed a judgement and no verifier judged makes the verdict not reviewed. The verifier's check fails, naming each finding it left unjudged, and the report resolves at its own severity, with no cap. The rule sits in core's adjudication, so the host's review, a recorded round's reader and every other caller decide it alike. A dismissed finding owes nothing. A review that ran no verifier is unchanged.

A report whose lens ran only at levels that do not verify, such as `quick` by default, was never owed a judgement. It keeps the advisory cap and leaves the review reviewed, as before; the cap now names that reason. The host records which findings it asked its verifier about, and the reader takes the same set from the round's records.

Why: a verdict states what was reviewed. A claim the review set out to judge and did not is a part it did not review, and the cap hid that as a lower severity. Reading `quick` findings as unreviewed instead would make every review with one not reviewed, which the plan did not ask for.
