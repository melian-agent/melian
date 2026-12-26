# The coordinator may record the read of a gap the maintainer already ruled on

The maintainer ruled on 2026-12-12, in the coordinator's session, that the coordinator may record the read of an acknowledge finding that is a gap he already ruled on in the same pull request or its issue. [The decision](../decisions-archive/2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) sets seven conditions and amends the delegation decision of 2026-11-28.

- `AGENTS.md` states the second delegation under "Who does what", and "Ready and queued" and step 5 of the loop say who records a read.
- No code changes. No file here guards trust or durability in code, so no mutation inventory is owed.

This pull request had a Melian round on each head. It had no Codex review, review of record or attacking review, which the maintainer agreed to on 2026-12-12, in the coordinator's session. Its first round raised five findings to acknowledge; the second commit rewords two quotes the round read as instructions to reviewers, makes the later paragraph of "Ready and queued" agree with the new rule, amends the Actions-round decision, and ties the delegation to lines unchanged since the ruling.
