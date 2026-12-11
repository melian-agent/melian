# read_diff says what changed in a file with no hunks

[Issue #750](https://github.com/melian-agent/melian/issues/750) closes faults the maintainer read on [pull request #739](https://github.com/melian-agent/melian/pull/739).

A file with no hunks now says what changed: only its mode or type, a move with its content unchanged, or an empty file added or deleted. Every prompt's file list shows a changed mode: a lens's with tools, and the quoted diff that triage and a lens with no tools read, which also gives such a file that row. Codex's review of the first reviewed head found the quoted diff left both out.

Three missing tests are added: a hunk header with a zero count, the 1,024-byte cut of a listed path at the bound and one past it in each of its three uses, and a call with an empty list of paths.

The first form of [pull request #753](https://github.com/melian-agent/melian/pull/753) also numbered each file in the list, let `read_diff` take those numbers, and keyed the "files read" record by number, so two files stored under one path could be told apart. The maintainer ruled on 2026-12-11, in the coordinator's session, that Melian will refuse to review a change whose file paths are not UTF-8 or hold a character `visibleText` escapes. [Issue #754](https://github.com/melian-agent/melian/issues/754) builds that refusal; this build still reviews such a change. Once it lands, no two files of a review share a stored or printed path, so the maintainer chose to drop the numbering rather than keep it until then, and the pull request removed it in its own commits.
