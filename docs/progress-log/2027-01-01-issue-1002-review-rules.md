# Issue 1002: the review rules that delta review replaced are gone

For [issue #1002](https://github.com/melian-agent/melian/issues/1002). [The decision](../decisions/2027-01-01-one-round-after-each-batch-of-fixes.md) says what goes, what stays of the four decisions it retires, and what it gives up. Documents only.

- **One case, before and after.** A builder fixes two findings in one file. Before: a range review on its own build, which set no status, then the coordinator's check that the ranges join up, then a status set by hand. Now: one round on GitHub, which reads that file again and decides the status.
- **What went away:** about 900 of the 17,000 words of `AGENTS.md`, with seven conditions and three cases for another full round.
- **Found on the way:** the issue named three decisions to retire. A fourth, of 26 December, amended two of them, and an amendment of a retired decision is refused. So it is retired too, with what still holds of it restated.
