# read_diff says what changed in a file with no hunks

[Issue #750](https://github.com/melian-agent/melian/issues/750) closes faults the maintainer read on [pull request #739](https://github.com/melian-agent/melian/pull/739).

A file with no hunks now says what changed: only its mode or type, a move with its content unchanged, or an empty file added or deleted. Every prompt's file list shows a changed mode, and the mode of a file added or deleted when it is not `100644`. The quoted diff that triage and a lens with no tools read gives such a file the same row. Codex's review of the first reviewed head found the quoted diff left both out. The `melian round` on the fix found an empty executable added or deleted read like an empty plain file, and that the quoted rows were tested for two of the four statuses; a later commit fixed both.

Three missing tests are added. One reads a hunk header with a zero count. One cuts a listed path at 1,024 bytes and one past it, in each of its three uses. One refuses a call with an empty list of paths.

The first form of [pull request #753](https://github.com/melian-agent/melian/pull/753) also numbered each file in the list. `read_diff` took those numbers, and the "files read" record was keyed by them, so two files stored under one path could be told apart. The maintainer ruled on 2026-12-11, in the coordinator's session, that Melian will refuse to review a change whose file paths are not UTF-8 or hold a character `visibleText` escapes. [Issue #754](https://github.com/melian-agent/melian/issues/754) builds that refusal; this build still reviews such a change. Once it lands, no two files of a review share a stored or printed path. So the maintainer chose to drop the numbering now, and the pull request removed it in its own commits.
