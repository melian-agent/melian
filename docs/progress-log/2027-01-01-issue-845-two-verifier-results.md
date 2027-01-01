# A stored round with two verifier results is not reviewed

For [issue #845](https://github.com/melian-agent/melian/issues/845).

- **Before,** a stored round that named two verifier results, the first failed and the second complete, read as passed. The reader kept one result, and each replaced the one before. **After,** such a round reads as not reviewed, and the reason says it names two.
- **No stored round changes.** A review writes one verifier result at most. Of the 467 rounds on `melian/state` on 1 January 2027, 438 name one and 29 name none.
- Keeping both results instead would also have caught the failure. It would still have accepted a round that no review writes, and would have joined the claims of two verifiers.
- Four tests failed first: two results with the first failed, with the second failed and with neither, and a round read with every record of its change. A round that names its failed result second was already not reviewed, but for that failure and not for the pair.
- A round names its records in ID order, and an ID changes with a test repository's commit times. So `verifierResults` in the test fixtures picks IDs that give each test the order it states.
- `melian records relay` still takes such a round, by the coordinator's answer on the issue. It reads as not reviewed once it lands.
- `packages/pipeline/src/recorded-round.ts` guards trust. [The inventory](2027-01-01-issue-845-two-verifier-results-mutants.json) holds five mutants: four claimed and killed, each by its one named test, at e9be5eb91, and one in a message that the enumerator ignores.
