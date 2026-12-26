# The principle that Melian stores facts and derives state

The maintainer ruled on 2026-12-11, in the coordinator's session, that this be recorded as an overall principle. [The decision](../decisions-archive/2026-12-11-melian-stores-facts-and-derives-state.md) states it, with the eight defects of [pull request #742](https://github.com/melian-agent/melian/pull/742)'s coverage document as its example.

- `docs/design.md` gains the principle under Principles.
- `AGENTS.md` gains the rule under Code, with the two tests a record's reader owes.
- No lens changes. The first reviewed head, be8ebdb93, added a rule `stored-answer` to the durability lens; its round and its review of record found the lens would drop most such findings, so the rule moved to [issue #752](https://github.com/melian-agent/melian/issues/752).
- The decision lists the pull request comment called the ledger, which is edited in place, as a known breach of its naming rule; [issue #751](https://github.com/melian-agent/melian/issues/751) tracks the rename, by the maintainer's choice of 2026-12-11.

Nothing is built. The coverage document is replaced by a reader over records in the work [issue #732](https://github.com/melian-agent/melian/issues/732) tracks. [Pull request #748](https://github.com/melian-agent/melian/pull/748), which repaired that document, was closed unmerged on 2026-12-11 by the maintainer's word.

No file here guards trust or durability, so no mutation inventory is owed.
