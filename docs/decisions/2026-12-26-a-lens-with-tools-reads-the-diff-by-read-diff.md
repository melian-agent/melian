# LENS-15. A lens with tools reads the diff by `read_diff`

A lens that lists any tool gets a prompt that lists each changed file with its status and line counts, and no diff text. So does a planner. They read the text with `read_diff`.

**One call** takes 1 to 100 paths, within 2,000 rows, 48 KiB and a 64 KiB bound on its arguments. Each file comes whole or not at all. The first may be partial, and `startLine` works only with one path. The reply lists the paths it did not read, quoted, within 16 KiB and 1 KiB a path.

**A file counts as read** only when every row came back whole. It is recorded under its head path, or its base path if deleted, never a rename's other path.

A lens with no tools gets the quoted diff, cut at the prompt limit. So does triage's decision model. The prober gets neither.

Today a full review still counts a lens as run when it read none or only some of the diffs. That is to end, by [LENS-8](2026-12-26-lens-budgets-and-a-budgets-end-counts-with-a-note.md)'s rule on a file nobody read (decided, not built, [issue #919](https://github.com/melian-agent/melian/issues/919)). In an owed-only round such a file already stays owed ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)).

Why: Melian could not say which files a lens read, and coverage needs that.

Decided: maintainer 2026-12-07 (cs) ("files go"; "739 no, wait for delta"; "739 dismiss") and 2026-12-26 (cs) (a file not read is not reviewed); what counts as read, rename keys and multi-file calls coordinator

Serves: [promise 7, 13](../promises.md).
