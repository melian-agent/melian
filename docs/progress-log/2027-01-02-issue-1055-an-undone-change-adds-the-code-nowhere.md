# An undone change adds the code nowhere

For [issue #1055](https://github.com/melian-agent/melian/issues/1055), by [the decision](../decisions/2027-01-02-a-change-is-undone-once-it-adds-the-code-nowhere.md).

The issue asked whether a finding needs [a rule of its own to survive the rename of its file](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md). It does. Without it, a file the change added loses its findings when its author renames it, since that looks like undoing the change. Six tests hold that.

Testing it showed a wider gap. The builder first called it narrow, a move with a heavy rewrite, and was about to ask the maintainer to accept it. The review of record then moved code with no edit at all, and the finding still ended. So the rule was changed.

The first rule looked for the finding's lines among those the change adds. An independent reader beat the plan for it by splitting a line, joining two, adding a comment, or adding an invisible character, so it asked whether the added text contains the line.

Then the reviews of the built code beat it again. Codex and two of Melian's reviewers each used a file that already held half of the line. The review of record put the code in the place of other code with the same line. Three reports of one weakness made it a question of design. The rule now reads whole files, and that took away its special case for binary files.

Reading whole files also says where the code went. So the finding's own lens reads that file, and a person is asked where it does not. Before, one verifier's word was enough there, which the maintainer was to be asked to accept.

The whole gate then found a fault in that. A person's dismissal holds only while every place the code can be is as they saw it. The builder had put the files the rule finds in the place of the one git finds, and a dismissal stood over a file nobody had seen. Which lens covers the code, and where the code can be, are now two questions.

Each rule was first counted on the shared records, over 65 honest undos. This one keeps two open, and at most one more for a cut text.

The mutation proof is in [the inventory](2027-01-02-issue-1055-mutants.json): 190 mutants in `packages/core/src/findings.ts` and `packages/pipeline/src/coverage-reader.ts`, 184 killed and six equivalent, each run against its one named test. An earlier pass over the same code left 28 alive, and most of those pointed at checks that did nothing. They were taken out, and not tested.
