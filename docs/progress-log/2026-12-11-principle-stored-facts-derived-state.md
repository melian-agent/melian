# The principle that Melian stores facts and derives state

The maintainer ruled on 2026-12-11, in the coordinator's session, that this be recorded as an overall principle. [The decision](../decisions/2026-12-11-melian-stores-facts-and-derives-state.md) states it, with the eight defects of [pull request #742](https://github.com/melian-agent/melian/pull/742)'s coverage document as its example.

- `docs/design.md` gains the principle under Principles.
- `AGENTS.md` gains the rule under Code, with the two tests a record's reader owes.
- The durability lens gains the rule `stored-answer`, so a review raises a stored answer that a decision reads back.

Nothing is built. The coverage document is replaced by a reader over records in the work [issue #732](https://github.com/melian-agent/melian/issues/732) tracks. [Pull request #748](https://github.com/melian-agent/melian/pull/748) is held until then.

No file here guards trust or durability, so no mutation inventory is owed.
