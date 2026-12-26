# Melian reads no .gitattributes

Amends: [A dismissal carries to a restatement](2026-11-08-dismissal-carries-to-restatement.md), "`--attr-source=<R's base>`"
Amends: [A fixed finding's debt follows a rename](2026-12-20-a-fixed-findings-debt-follows-a-rename.md), "It reads attributes from the change's base, as core's diff does"
Amends: [Melian's git pins `core.useReplaceRefs` off as well](2026-11-17-git-pins-core-use-replace-refs.md), "The floor stays at git 2.40"

Status: the maintainer ruled "Ignore attributes" on 2026-12-26, in the coordinator's session. He knew that a team must then leave a generated file out in `melian.yaml`, with one entry for each lens. He ruled "git 2.41" on 2026-12-27, his time, in the same session. It serves [promises 13, 15 and 24](../promises.md).

## Problem

A repository's `.gitattributes` changes what git shows of a file. `*.ts -diff` calls every TypeScript file binary, so its diff has no lines. `working-tree-encoding` rewrites a file as git checks it out, and `filter` runs a program on it. Melian read these from a change's base for its diffs, searches, line maps and renames, and from the change itself for a static tool's checkout. What a lens or a tool sees of the code should be the code.

## Choice

- Melian reads no `.gitattributes` a repository holds, from any commit. Every git command that shows a change, or checks one out for a tool, names git's empty tree as the source of attributes. `withoutAttributes` in `packages/core/src/git.ts` is the one place that says so, for both of git's object formats.
- `isCommitId` says what a full commit ID is, and `withoutAttributes`, the searches and the checkouts refuse anything else, since git would read a wrong option as the name of a ref.
- Melian needs git 2.41 or later, by that ruling. It said 2.40, but 2.40.1 rejects the option, so every diff failed there. A run of 2.41.0 and 2.42.0 showed that both pass the option on to a checkout.
- git still calls a file binary by its content, so an image has no lines, as before.
- `git status` keeps the attributes. It compares a person's own files with their commit, and judges nothing.
- A person's own attributes are theirs, and still apply to a diff and a search. A static tool's checkout reads neither their `core.autocrlf` nor their attributes file, `core.attributesFile`, nor their machine's. It still reads the clone's `.git/info/attributes`, which git has no option to turn off. So a person who changes a line end or a filter there between two reviews of one tree can have the second use the graph Enola saved under the first. Each clone saves its own graphs, so no other clone is touched. It was so before this decision. The maintainer read this limit on 2026-12-27, in the coordinator's session.
- Two Biome rules hold the line. `biome/attributes-read.grit` reports a diff, a search or a `git worktree add` that reads attributes; its header names what it cannot see. `biome/policy-at-merge-base.grit` reports a policy source read at a merge base, by [the decision of 2026-12-25](2026-12-25-the-branch-a-range-names-judges-it.md). `biome.json` lists the four files that may: two compare the base with the head, and [issue #932](https://github.com/melian-agent/melian/issues/932) carries the other two.

The other way was to read them from the base branch's tip. It would keep a team's marks, but the diffs and searches hold no such commit, so it needs a new field in what Melian stores. The checkouts need the empty tree anyway.

## What a team writes to leave a file out

A `-diff` or `binary` mark no longer keeps a file from review. For a generated folder `gen`:

- **Lenses.** In the root `melian.yaml`, under each lens: `lenses: { correctness: { paths: ["**", "!gen/**"] } }`. That suits a lens that reads every file. `paths` replaces the lens's own globs, so for a lens with narrower ones, write those and `"!gen/**"`, such as `["src/**", "!gen/**"]`. No one setting covers them all. When only `gen` changed, the review lists each lens as skipped, `no paths`. The setting is read from the base, so a change cannot set it for itself.
- **Guardrails.** They read every changed file. A `forbidden-patterns` or `forbidden-paths` rule takes its own `paths`.
- **Biome.** `files.includes` in `biome.json`, such as `["**", "!gen"]`.
- **tsc.** `include` or `exclude` in `tsconfig.json`.

## What it gives up

- A file a team marked now has its lines reviewed until the team writes the above.
- A file whose shown lines change is read once more, since a record holds a digest of the lines it covered.
- A tool sees a file as git stores it, whatever the repository's marks or the reviewer's git configuration say, but for `.git/info/attributes`. A file kept by Git LFS is its pointer, and a file marked `eol=crlf` has the line ends git stores.
