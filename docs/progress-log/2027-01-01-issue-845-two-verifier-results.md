# A stored round with two verifier results is not reviewed

For [issue #845](https://github.com/melian-agent/melian/issues/845).

- **Before,** a stored round that named two verifier results, the first failed and the second complete, read as passed. The reader kept one result, and each replaced the one before. **After,** such a round reads as not reviewed, and the reason says it names two.
- **No stored round changes.** A review writes one verifier result at most. Of the 467 rounds on `melian/state` on 1 January 2027, 438 name one and 29 name none.
- **The round keeps its findings.** The first version refused the whole round, as the older cases do. That dropped what the round's static checks found. A status reads those from their own round alone, and passes over a round that is not reviewed once another passes. So a finding that blocks would have vanished. [The first round on the pull request](https://github.com/melian-agent/melian/pull/1033#issuecomment-8293464357) found it. The round now gets one failed check that says why, and its findings still block.
- [Issue #1037](https://github.com/melian-agent/melian/issues/1037) has the older cases that still drop such a finding.
- Five tests failed first: two results with the first failed, with the second failed and with neither, a round read with every record of its change, and such a round with a finding that blocks. A round that names its failed result second was already not reviewed, but for that failure and not for the pair.
- A round names its records in ID order, and an ID changes with a test repository's commit times. So `verifierResults` in the test fixtures picks IDs that give each test the order it states.
- `melian records relay` still takes such a round, by the coordinator's answer on the issue. It reads as not reviewed once it lands.
- `packages/pipeline/src/recorded-round.ts` guards trust. [The inventory](2027-01-01-issue-845-two-verifier-results-mutants.json) holds 14 mutants: ten claimed and killed, each by its one named test, at 1b9389f4f, and four in text that the enumerator ignores.

## The last rounds

Two full rounds read 54d461c1e, one of them on the branch's own build. Each found one gap in the tests, and none in the code. No test held three results, so a guard on exactly two would have passed. No test saw that the added check is failed and not skipped, and a policy can let a skipped check pass. Both are held now, each shown by changing the code by hand. All ten claimed mutants were run again after that and failed.
