# read_diff names files by number

[Issue #750](https://github.com/melian-agent/melian/issues/750) closes three faults the maintainer read on [pull request #739](https://github.com/melian-agent/melian/pull/739).

Two changed files could reach a lens under one name: a tab and its escaped text print alike, and core stores a non-UTF-8 name in the percent form a literal name can hold. The file list now numbers each file by its place in the revision's full file list, and `read_diff` takes those numbers in a `files` argument of its own. `paths` keeps working for an exact stored path that only one file holds, and its fallback to a printed form is gone.

The "files read" record keyed each entry by path, so reading one of two files stored under one path counted both. Each entry now carries the file's number, and an entry written before it counts as not read. The coordinator lifted the brief's "no new stored field" for this one change, and [the decision](../decisions/2026-12-11-read-diff-names-files-by-number.md) says why the lens document takes no version.

A file with no hunks now says what changed: only its mode or type, a move with its content unchanged, or an empty file added or deleted. The listing shows a changed mode.

Three missing tests are added: a hunk header with a zero count, the 1,024-byte cut of a listed path at the bound and one past it in each of its three uses, and a call with an empty list.

The coordinator's answers on the approach are recorded on the issue, and are not maintainer rulings.
