# The round on the first reviews' fixes

For [pull request #956](https://github.com/melian-agent/melian/pull/956). One round read the whole batch, 0cacb4445...2f295ecb8. It did not block, and left seven findings to acknowledge.

- 22ff13631645fac8: the rule did not hold a file a team adds to the policy notice's list. It does now, by the base branch's own policy. A file that a tool's configuration reaches under another name is a limit the decision names, since the notice does not know it either.
- ffa2622687d4a4ed, which I had left as 657a3dd6b602d26d: a file name that is not UTF-8 was shown wrongly. It is shown as a diff shows it.
- fd0132f8a10c5f2a, 7c0456175efb553c, c1ac283ebe81bb7a and 9e02e44519de4c82: four branches had no test of their own. Each has one.
- 0c6ac946db441ec3: the policy notice on AGENTS.md, which is the maintainer's to read.

Of the advisories, `docs/design.md` now says that the head takes files over, and two tests use the shared helper. 76bf37dc0973f2fc asks for an amendment file. The decision is this pull request's own and not yet on `main`, so it is edited in place.

[2026-12-27-merge-the-base-first-batch-round-mutants.json](2026-12-27-merge-the-base-first-batch-round-mutants.json) names the 26 mutants of the lines this pass changed. All are killed, each run alone against its named test.
