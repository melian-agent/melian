# Issue 1002: the review rules that delta review replaced are gone

For [issue #1002](https://github.com/melian-agent/melian/issues/1002). [The decision](../decisions/2027-01-01-one-round-after-each-batch-of-fixes.md) says what goes, what stays of the four decisions it ends, and what it gives up. Documents only.

- **One case, before and after.** A builder fixes two findings in one file. Before: a range review on its own build, which set no status, then the coordinator's check that the ranges join up, then a status set by hand. Now: one round on GitHub, which reads that file again and decides the status.
- **What went away:** about 900 of the 17,000 words of `AGENTS.md`, with seven conditions and three cases for another full round.
- **Found on the way:** the issue named three decisions to retire. A fourth, of 26 December, held more of the same rules, so it ends too. The three could not be retired. The index refuses that for a decision that any other amends, even where the other is retired itself. They are amended in whole instead.
- **The first reviews** read `c175fda13`. Codex approved. The other two found that the coordinator's power reached findings no status had counted, that a dismissal could answer for a file the maintainer had not read, and that a finding of a round on the branch's own build had no way to be answered. The text closes each.
- **The second** found that the text promised a fresh read after any changed rule, where an edited reviewer gets none. The maintainer accepted that, and the text says so.
