# The coordinator may record the read of a gap the maintainer already ruled on

The maintainer ruled on 2026-12-12, in the coordinator's session, that the coordinator may record the read of an acknowledge finding that is a gap he already ruled on in the same pull request or its issue. [The decision](../decisions/2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) sets seven conditions and amends the delegation decision of 2026-11-28.

- `AGENTS.md` states the second delegation under "Who does what", and "Ready and queued" and step 5 of the loop say who records a read.
- No code changes. No file here guards trust or durability in code, so no mutation inventory is owed.

By the maintainer's word, "just push the change fast track, no need for another review", this pull request ran a Melian round for its status and no Codex review, review of record or attacking review.
