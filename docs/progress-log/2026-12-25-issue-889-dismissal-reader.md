# A dismissal names the reports it answers: the record and its readers

For [issue #889](https://github.com/melian-agent/melian/issues/889), the first of two pull requests. The command that writes the record comes in the second.

A shared dismissal copied the finding it answered, so it could be made only where that finding was stored: on the machine that ran the review. Payload version 3 names each report instead, by its round, its record and its hash. A reader takes the lines, the trigger and the cited files from the records it names, by [the decision](../decisions/2026-12-25-a-dismissal-names-the-reports-it-answers.md).

What changed:

- `packages/core/src/record-payloads.ts` checks the new payload. Versions 1 and 2 read as before.
- `packages/pipeline/src/answered-reports.ts` looks up the reports a dismissal names, and says why it found none.
- `packages/pipeline/src/coverage-reader.ts` closes a standing report by the lines of a named one, as it did for a copy. It now also closes a report that had fallen before the dismissal, which nothing could close until now.
- `packages/pipeline/src/recorded-round.ts` reads the new record for a round with no basis, and hands the coverage reader the branch's tip to look reports up in.
- `melian coverage` and `melian findings --records` print each dismissal that applies to nothing, and why.

One part waits for the maintainer: whether a dismissal goes on closing a report once an edit elsewhere in a cited file makes it fall. It does not yet, so a person dismisses it again. `Judgements.#outlives` is the one place the answer goes.

## The attack on the rule

A fresh agent wrote 81 cases on real git repositories against the first draft, before any code. 19 of 51 broke it, and each fix is in the rule. 49 of the cases now run against the real reader in `dismissal-names-reports.test.ts`, under the names they had. The rest compare answers to the open question, or need the command.
