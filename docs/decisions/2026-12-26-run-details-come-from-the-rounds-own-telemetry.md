# PUBLISH-8. Run details come from the round's own telemetry

Run details are a round's time, tokens and cost. Each completed review stores a snapshot of them under its round's ID (`melian.run-details`). Melian takes it only while the round still owns its adjudication, checks and preparation record. A budget shows only at four fifths or past, or when it ended the lens, with a note that cache reads are left out. Publication checks the round's ID again, on a replay too, and leaves out the table for a round with no snapshot of its own.

Why: [PR #201](https://github.com/melian-agent/melian/pull/201) hid one lens spending 1.54M tokens.

Decided: maintainer 2026-10-25 and 2026-10-27, [issue #213](https://github.com/melian-agent/melian/issues/213)

Serves: [promise 11](../promises.md).
