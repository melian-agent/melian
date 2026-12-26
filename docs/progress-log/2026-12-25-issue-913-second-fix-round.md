# Issue 913's second fix round

For [issue #913](https://github.com/melian-agent/melian/issues/913). A round on [pull request #931](https://github.com/melian-agent/melian/pull/931)'s second fixes, 7330ebdd4...5fb87464c, did not block. It left three findings to acknowledge and two advisories.

- 602833ad1bc94e3b and 27517d4766c8a4a3: the name was still checked in one call to git and read in another, for a form such as `main~1`. This was the second round running to find that gap, so the gap itself is gone. `commitOf`, the one function that reads a commit for a range, takes the commit and git's warning from one call. The `sideOf` of the pass before is removed.
- 9501061310ab5010 and 56a9a51c240a28e7: no test held that a changeset read back from a store refuses a shared name, in `namedBase()` and in `mergeBases()`. One does now.
- 88c28f1f1ed92764: a stored pull request's policy came from a read of its own. It now takes the commit its changeset was read at.

Two of the new tests failed before the change: a tag deleted between the two calls was missed, and a pull request's policy followed its moved base.

[2026-12-25-issue-913-second-fix-round-mutants.json](2026-12-25-issue-913-second-fix-round-mutants.json) covers the whole pull request at its new code, `origin/main` at 9ae377153 to this pass, with claims in `changeset.ts` and `commands.ts`: 25 mutants, all killed, each run alone against its named test. One survived at first and got a test.
