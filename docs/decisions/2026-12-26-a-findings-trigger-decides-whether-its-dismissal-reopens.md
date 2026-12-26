# FINDING-5. A finding's trigger is one test of whether its dismissal reopens

A trigger is the changed code a dismissal answered. If that code changes, the dismissal reopens. A hunk is one block of changed lines, and carries its file and a stable index.

- **An `introduced` finding's** trigger is the hunk it sits in, hashed by its added lines. Its dismissal reopens when that hash changes.
- **An `affected` finding's** trigger holds a `proof`: `{ file, hash }` for each hunk that proved its cause. The hash covers added and removed lines alike, each keeping its `+` or `-`. Each new report's proof joins the set until the finding reopens. The dismissal reopens only when one of those hunks has no hunk of equal content in its file.
- **An Enola finding's** ID hashes only the line it starts on. Its region, and its trigger when `introduced`, are the whole span Enola gives.

A dismissal of a static finding carries across versions of the tool. [FINDING-20](2026-12-26-a-dismissal-holds-only-while-the-lines-it-cites-are-untouched.md) adds a second test, on the lines cited.

Why: Hashing the cited hunks tied a dismissal to what a lens happened to cite.

Decided: Enola: maintainer 2026-11-13, [issue #346](https://github.com/melian-agent/melian/issues/346) option A, a builder's session, and that a dismissal carries across versions of the tool, the same day (cs); rest not recorded

Serves: [promise 4](../promises.md).
