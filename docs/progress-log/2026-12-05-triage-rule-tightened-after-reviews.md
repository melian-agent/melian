# Decision: the late-round triage rule, tightened after its reviews

The maintainer tightened [the triage rule](../decisions/2026-12-05-coordinator-triages-late-round-findings.md) on 2026-12-05, in the coordinator's session, after the three reviews of the first draft's head. This entry follows [the first entry](2026-12-05-coordinator-triages-late-round-findings.md).

- Commit 87647683e rewrites the decision: lens findings only, the highest lens severity, lines a fix commit added, protected sources by source, no dismissal, and whose ratings count. It answers the round's findings 327c605ee4fa1c4c, 204698e2567bd175, 4121cf2ec29aea5c, 4741072e6457518b and 81e31941fef5976c, and the review of record's R1 to R3.
- Commit 67c7a0fac splits the `AGENTS.md` bullet and says what a builder checks, answering R4 and R5.

It changes no code, and no file here guards trust or durability. It does change who may triage, which is process.
