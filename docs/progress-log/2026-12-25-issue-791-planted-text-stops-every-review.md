# An unanswered report of planted text stops every review counting

[Issue #791](https://github.com/melian-agent/melian/issues/791) and [issue #789](https://github.com/melian-agent/melian/issues/789), in [pull request #917](https://github.com/melian-agent/melian/pull/917). [The decision](../decisions/2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md) holds the rule.

`CoverageReader` gathers every report of planted text from the changeset's lens records, `planted`, and asks of each whether a dismissal as a false alarm applies. While one has none, each row is owed for `injection` and each fix check is barred. `PlantedText` replaces `InjectionVoids`, which compared the files each run was shown. The reader's source is ten lines shorter.

A first build is on `claude/issue-791-opened-files` at `7015f0094`, unmerged. It recorded what each run was given and matched texts, in 2,145 added lines. Two attacks each broke its matching in new ways.

Closing a report whose text was real and is gone is [issue #916](https://github.com/melian-agent/melian/issues/916), since the record it needs is on another branch.

## Red, then green

`coverage-reader.test.ts` with the new tests failed 13 of 329 against the reader at `40042149c`, and passed all 329 with the change at `9c8fdf6b3`. Of the 13:

- Five said `covered`, or gave no reason, where a report was unanswered, the renamed file of [issue #789](https://github.com/melian-agent/melian/issues/789) among them: `expected 'new.md correctness: covered' to be 'new.md correctness: injection'`.
- Two found a dismissal as "won't fix" bringing reviews back.
- Three needed the new list of unanswered reports, or its text.
- Three were older fix-check cases, and a fourth, whose row now also gives the reason `injection`.

Three new tests passed at once, since they hold what was already so: a verifier's refutation answers nothing, a report at other entries starts it again, and another changeset's report is not read. One older test went, which held that a run shown other files still covered.

## Mutation proof

The inventory, `2026-12-25-issue-791-mutants.json`, covers `40042149c...9c8fdf6b3` and claims `coverage-reader.ts`: 108 mutants. Each ran by hand at `9c8fdf6b3`, against one named test alone that passed unmutated first. 106 were killed, 28 of them by a new test. Two are equivalent, and their rows say why.
