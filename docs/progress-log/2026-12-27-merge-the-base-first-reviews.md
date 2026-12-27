# The first reviews of merging the base first

For [pull request #956](https://github.com/melian-agent/melian/pull/956), on the head 0cacb4445.

- R1 and R3 of the review of record: the rule left out files a change takes over from its merge base. It now holds every file the policy notice reports. That list replaced three cases of my own, and would have stopped the same 21 pull requests.
- dcef629651f9af39, R2 and Codex's second finding: an import that `.gitignore` kept out was not held, and nor was the `.gitignore`. Both are now.
- 79cf5569813559c6, a5ae04ab611db763, 6db0465ce289dc99 and Codex's first finding: a stored changeset whose base branch had moved crashed the rule, or passed it with nothing compared. It is refused now.
- ebda483c6226a206: file names went into the `--json` error unescaped. The message escapes them.
- 4ccfe40b62337af9 and 4d23342ddf2d7bef: a test of the order ran no check and asked no lens. It runs both now, and reads the check runs stored, since a finished task leaves the harness's list.
- R4: a `docs/design.md` too large to read stopped a review with no word on merging. It is held alone.
- 5b2873b784769b7e, ad5d92f231457862, 1fa606bf82aca80f and 8958d358ed7a24bb: the submodule option, a comment, a long sentence and the workflow's account in AGENTS.md.
- 657a3dd6b602d26d is left. A name that is not UTF-8 is still matched by its folder, and only its spelling in the message suffers.
- 34b1696bd45c77aa is gone with the code it was about.

[2026-12-27-merge-the-base-first-reviews-mutants.json](2026-12-27-merge-the-base-first-reviews-mutants.json) names each mutant again, since most of the code changed: 200, with 199 killed and one equivalent. Each ran alone against its named test.
