# A change that starts from rules its base branch never held merges it first

Amends: [The branch a range names judges it](2026-12-25-the-branch-a-range-names-judges-it.md), "What still reads the merge base", and the rule that decision did not take

Status: the maintainer ruled "932 merge main first" on 2026-12-27, his time, in the coordinator's session, [recorded on issue #932](https://github.com/melian-agent/melian/issues/932). He was told that about one pull request in twenty here would have met the stop once while it was open, most of them honest, and that one command clears it. The three conditions he was given are in the choice below. The rest is the builder's. It serves [promise 15](../promises.md): a change never chooses how it is judged.

## Problem

A review compares the head with the merge base, the newest commit both branches share. It reads a few files there that say how the change is judged. The merge base can be a commit of an earlier branch that `main` has merged, and `main` was never at it.

Example, for a checked-out range with Enola on: a branch deletes `enola/constraints/layers.yaml` in one commit and restores it in the next. `main` merges it. `feature` grows from the deleting commit, restores the file, and adds an import the rule forbids. `main` and the working tree both hold the rule, but the merge base does not, so the review passed.

A change also takes over the files of its merge base that it does not edit, those that say how it is judged included.

## Choice

The rule applies where the merge base is not one of the base branch's own commits. The files that say how a change is judged must be there, all together, as the base branch had them at one moment since the earlier branch left it. If they are not, the review stops before it runs a check, reads a login or asks a model. It names the files, and the commit to merge. Merging it makes it the merge base, so the stop is gone.

- **The base branch's own commits** are its first parents. The moments run from the newest one the merge base holds to the one that merged the earlier branch.
- **All together**, because a rule can move from one file to another in two commits. Each file is then as `main` had it, and the rule is in neither.
- **The list comes from the code that reads them.** It holds every file the policy notice reports an edit to, by that notice's own `isPolicyFile`: `melian.yaml`, lenses, standards, and each static tool's configuration, `package.json` included. It adds the files a team lists under `guardrails.policy-change-review.files`, by the base branch's present policy, the files that other code reads at the merge base, by that code's own pattern or links, and what the standards for the changed files import. `JudgingFiles` in `packages/pipeline/src/judging-files.ts` joins them, and nothing there is a path written by hand. A file is looked for by name or pattern, so one that the merge base lacks counts.
- **A `.gitignore`** counts once it has kept an import out of the standards.
- **A stored changeset** whose base branch no longer holds the merge base is refused, with advice to resolve the range again.
- **A shallow clone that cannot tell** is refused, with advice to fetch the whole history. It can tell where it sees that the merge base is the base branch's own.
- `melian review` asks first, and so does `reviewChangeset`, so another host is held to it. A `melian round` comment names the commit to merge.
- The executable bit is not compared. A file and a link to it differ.

Two reads leave the merge base instead, since nothing stores them: a checked-out range's probe settings and writer trust, and the configuration `melian mutants list` reads. Both now come from the commit the named base is at. So `mutation-enumeration.ts` leaves the list of files that `biome.json` lets read the merge base.

Nothing new is stored and no key changes.

## What it gives up

- **A base branch moved by rebase or fast-forward.** Each commit it took is then its own, and git cannot say that it was never at one. [Issue #911](https://github.com/melian-agent/melian/issues/911) tracks that limit. A merge queue that makes merge commits, as this repository's does, has no such commit.
- **A file a model opens on its own.** A lens can read any file at the base. Only those on the list above are held.
- **A tool's configuration under a name of its own**, such as a file that `tsconfig.json` extends. The policy notice does not know it either. A team that lists it under `guardrails.policy-change-review.files` has both.
- **A stacked change** is compared with its parent's branch, whose own commits it may start from. It is held to `main` once it targets `main`, where a new review is due.
- **An honest author is stopped** when an earlier branch and `main` both changed such files while it was open, and when `main` took a text up only later.

## What was tried

The rule ran on 58 git histories and 2,760 random ones before it was built. `packages/core/test/base-line.test.ts` keeps the histories, and checks that merging the base clears each stop.

- Each file alone, compared with two moments, stopped an author who had picked a commit from `main`, and let the move between files through.
- Reading these files at the base branch's tip instead stores a commit in three tasks and changes their keys. The tools a lens uses would then read two commits as one base.
- Over the last 400 merges here, the rule would have stopped 6 pull requests as they merged, and 21 at some commit while they were open. A first form, which held only the files read at the merge base, would have stopped 4 and the same 21.
