# STATIC-7. tsc's projects come from `tsc --showConfig`

A project is one `tsconfig` that tsc can check. For each, Melian runs `tsc --showConfig -p <project>` in the worktree, under tsc's timeout and output bound, and reads what tsc itself says the project holds:

- a project whose `files` is not empty is checked;
- one with no files is replaced by its references;
- one with neither runs under `tsc -p`, and TS18002, TS18003 and TS5083 become findings on line 1.

If no project checked any file, the check fails with `nothingToCheck`. A `--showConfig` that exits non-zero or prints no JSON fails it with `toolFailed`.

**A package the change adds.** The review never installs what a change names. So tsc reports a missing module for a package the change itself adds, and today that blocks. It is to block nothing, and the review is to say so (decided, not built, [issue #680](https://github.com/melian-agent/melian/issues/680)). The pull request's own CI installs the package and checks it.

A project or file whose real path leaves the worktree is refused. The refusal names the project, never the file.

Why: Reading `extends` by hand made one project falsely empty, and a run that checked nothing read as clean.

Decided: maintainer, two rulings on [issue #312](https://github.com/melian-agent/melian/issues/312), dates and places not recorded, and 2026-12-26 (cs), "680 set aside"

State: built, except for a package the change adds

Serves: [promise 3, 13, 17](../promises.md).
