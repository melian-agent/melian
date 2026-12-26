# LENS-7. A lens whose paths match nothing is an allowed skip

A lens's `paths` say which files it reviews. When none of them match a changed file, the lens records `skipped` with the reason `no paths`, and that skip is allowed. A renamed file counts under both its old path and its new one. A lens that covers only the old path then covers the new one too. `enabled: false` is still a skip the repository must allow.

No configuration file switches off the review of itself. Each `melian.yaml` is judged under the directory above it. The skip has a different reason when the lens's paths match but no file is left to cover ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)).

Why: A pull request that changed only goldens read as not reviewed. A rename must not let an author choose by file name whether a lens reads the change.

Serves: [promise 13, 15](../promises.md).
