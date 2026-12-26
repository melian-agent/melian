# Issue 913's third fix round

For [issue #913](https://github.com/melian-agent/melian/issues/913). A round on [pull request #931](https://github.com/melian-agent/melian/pull/931)'s third fixes, 5fb87464c...60dcebf9b, did not block. It left three findings to acknowledge and four advisories.

- 3db65758f073d04d, bb6f432867c870a9, da27d39924f74ab9 and 40b5708355342e8f: a side's commit came from one call to git, and its name in the changeset's ID from another. A ref that changed between them put the review under another ID, though the policy stayed right. `sideOf` now asks git for the commit, the full name and the warning in one call.
- 346a5f746a90c5e3: the test of a stored pull request's policy could not tell the base branch's tip from the merge base. Its base branch has now moved on.
- 387a10b59d9d2541: the test of a tag deleted between two calls proved nothing once one call did both. It is gone.
- d2a0f8b14616d1d9: the core guideline named `rev-parse --verify --quiet` as how git says a name is unknown. It names the message read now.

[2026-12-25-issue-913-third-fix-round-mutants.json](2026-12-25-issue-913-third-fix-round-mutants.json) covers the whole pull request at its new code, from `main` at 9ae377153, with claims in `changeset.ts` and `commands.ts`: 32 mutants, all killed, each run alone against its named test.
