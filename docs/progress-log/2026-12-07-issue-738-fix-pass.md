A fix pass on [pull request #739](https://github.com/melian-agent/melian/pull/739), for [issue #738](https://github.com/melian-agent/melian/issues/738), after its second Melian round and the review of record.

`read_diff` now reads several files a call. It takes 1 to 100 paths and returns their diffs in the order named, each in its own block, under the bound every lens tool shares; a file after the first joins only whole, and the first may return in part, read on from `startLine` when the call names it alone. One quoted listing ends the call with each path it did not read. A call still counts as one tool call. Before this, a lens at `quick`, with 30 calls, could not read a change of 31 files, where the quoted prompt had carried up to 200 KB of diff for no calls. The decision file records the rules, which are the coordinator's answers, and amends the enclosing functions clauses on where the function blocks sit for a lens with tools.

The refusal of a renamed file's old path named both paths in its own prose, so a head could choose text a lens read as Melian's. The paths now appear only inside the quoted listing. The test failed at 53eb0a60e because the renamed path appeared outside the quote, and passes at 0676d7f2f.

The parity loop and the miss-cause report each gained a test that supplies `diffRead`; each fails when its reader goes back to counting only the files the prompt showed. A direct test of `read_diff` shows the lens policy, not Pi, refusing it to a prober, a verifier and a lens with no tools, and recording nothing.

The maintainer answered "739 dismiss" on 2026-12-07, in the coordinator's session: a lens that read no diff, or not every file's, is recorded as run until the delta review. Nothing in this pass guards it.
