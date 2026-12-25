# Issue 805: corrections from the rounds on 20eb4e3

[Issue #805](https://github.com/melian-agent/melian/issues/805), [pull request #857](https://github.com/melian-agent/melian/pull/857). The Actions round and the coordinator's host round on 20eb4e3 found five text defects. The coordinator set the approach for each:

- A verification claim of payload version 5 closes no sighting, since its round names records whose texts its verifier never saw. Every standing finding it covered is asked again once, as a carried candidate.
- A dismissal of a fallen sighting applies only while the sighting's cited entries are what they were at the head it was made on. Any later change ends it. The reader derives those entries from git, so nothing new is stored, and [issue #889](https://github.com/melian-agent/melian/issues/889) settles the dismissal's shape.
- A round with a basis reads its dismissals from the tip, under their own rules, since every round of a revision stands until [issue #395](https://github.com/melian-agent/melian/issues/395) and the gate takes the worst. The reader's verdict names the dismissals it applied and the commit it read them at.
- The reader takes a record in `probed` from a fix-check claim's `checks` as well as its `from`, so the check's claim can hold.
- The summary of part (a) now keeps only the unjudged probing sighting open, not its whole finding.
