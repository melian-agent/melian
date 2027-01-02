# An undone change adds the code nowhere

For [issue #1055](https://github.com/melian-agent/melian/issues/1055), by [the decision](../decisions/2027-01-02-a-change-is-undone-once-it-adds-the-code-nowhere.md).

The issue asked whether a finding needs [a rule of its own to survive the rename of its file](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md). It does. Without it, a file the change added loses its findings when its author renames it, since that looks like undoing the change. Six tests hold that.

Testing it showed a wider gap. The builder first called it narrow, a move with a heavy rewrite, and was about to ask the maintainer to accept it. The review of record then moved code with no edit at all, and the finding still ended. So the rule was changed.

Two measurements on the shared records chose it. Git's own answer on moved lines was already in the code and looked best. It would have asked about five honest undos. Looking for the finding's lines in what the change adds asks about two of 65, and needs no git command.

An independent reader then beat the first plan, which looked for equal lines: by splitting a line, joining two, adding a comment, or adding an invisible character. The rule now asks whether the added text contains the line.

The mutation proof is in [the inventory](2027-01-02-issue-1055-mutants.json): 72 mutants in `packages/core/src/findings.ts` and `packages/pipeline/src/coverage-reader.ts`, 67 killed and five equivalent, each run against its one named test.
