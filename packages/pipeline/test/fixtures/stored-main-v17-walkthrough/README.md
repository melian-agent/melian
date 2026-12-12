# Main's version-17 verdicts, with a walkthrough

`state.sqlite` was written by main's code at `cd578afb0` (Merge pull request #749), whose verdict document is version 17.
The recorder, `write.ts`, resolves a two-commit repository from `test/fixtures/repo.ts`, stores a pull-request provenance, and runs `summarizeReview` once on a scripted light model, which writes a walkthrough under its request's key.
`recorded.json` is what the recorder printed: the root conversation's ID, the revision, and the verdict document with its version.

The recording ran in a detached worktree of that commit, at `test/fixtures/`, with that worktree's own installation and `node --conditions=@melian-agent/source`.
No stored shape is written by hand. Do not re-record it with a later build.

`stored-main-v17` holds no walkthrough, so only this fixture shows that a version 17 document's walkthroughs stay where version 17 put them.
