A person can now close a report of planted text that was real and has been removed, for [issue #916](https://github.com/melian-agent/melian/issues/916), stacked on [pull request #935](https://github.com/melian-agent/melian/pull/935). [The decision](../decisions/2026-12-25-planted-text-that-is-gone-is-closed-at-a-commit.md) holds the rule and its example.

- `CoverageReader` counts only runs and verifier answers from the commit the report was closed at, or with it in their history, and only where the text was gone. No stored shape and no command is new.
- `PlantedLines` asks git where the reported lines stand. It compares the report's own copy of them, so a rename, an indent or an edit beside them closes nothing, and a commit a force push took away is not needed.
- `melian dismiss` says whether the report closed, and `melian coverage` names both ways to answer one.

[2026-12-26-issue-916-planted-text-that-is-gone-mutants.json](2026-12-26-issue-916-planted-text-that-is-gone-mutants.json) holds the 230 mutants of the four files that guard trust or durability, listed over 3be21d6e7...f3744f733. Each was run by hand against one named test alone, which passes unmutated: 224 fail their test, and six are equivalent, each with its reason.
