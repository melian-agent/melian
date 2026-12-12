# Melian refuses a change whose file paths it cannot name safely

Status: ruled by the maintainer on 2026-12-11, in the coordinator's session, on [issue #754](https://github.com/melian-agent/melian/issues/754). Shown a review of the earlier rule for that issue, the simpler rule it pointed to, and its cost, he said: "refuse such names, and file a follow up for the wider change to make them safe to review across melian". The follow-up is [issue #755](https://github.com/melian-agent/melian/issues/755). The wording below is the coordinator's, from [its comment on the issue](https://github.com/melian-agent/melian/issues/754#issuecomment-7609737503).

Choice:

1. A changeset is never reviewed when any changed file's path, on either side of the change, is not valid UTF-8, or holds a character that `visibleText` escapes.
2. The review ends not reviewed, exit 2, before the lens task's creation commit, and stores no round and no record a later round could reuse.
3. The reason names each such file by its bytes as git quotes them, passed through `visibleText`, so two files that share a stored name are told apart.
4. The check runs in `Changeset.resolve`, which every CLI route passes through, and again in `reviewChangeset`, for a library caller that builds a changeset another way.

Why: Melian stores a path that is not UTF-8 percent-encoded and shows a lens every path through `visibleText`, so two different files can share one stored or printed name. A file named `caf\xe9.ts` and one literally named `caf%E9.ts` both read `caf%E9.ts`; a finding, a coverage entry or a dismissal for one then attaches to the other. Making every reader tell such files apart touches each place a path is a key. Refusing the names keeps every review's paths distinct at once, at the cost of an author renaming a file Melian will not review. Such names are rare in source trees.
