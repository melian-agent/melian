# The branch a range names judges it

Amends: [STORAGE-32](2026-12-26-an-owed-only-round-acts-on-the-answer-it-rebuilt.md), what it holds of [A basis's policy commit is on the base's history](../decisions-archive/2026-12-24-a-basis-policy-is-on-the-base-history.md): the policy a range's review with no basis is decided under
Amends: [TRUST-20](2026-12-26-probes-may-run-up-to-eight-pinned-tools-the-base-names.md), what it holds of [Probes run the pinned tools the base policy names](../decisions-archive/2026-12-06-probes-run-pinned-tools.md): "A three-dot range reads the merge base"
Amends: [STATIC-16](2026-12-26-static-mutation-is-an-opt-in-audit-test-selection-asks-vitest.md), what it holds of [How the mutation check reruns only later changes](../decisions-archive/2026-10-16-mutation-reruns-later-changes.md): "A branch range reads policy at its merge base and is not affected"

Status: the coordinator's choice of 2026-12-25 on [issue #913](https://github.com/melian-agent/melian/issues/913#issuecomment-8072971263), the first of the two ways that issue gives. It is not a ruling. It serves [promises 13 and 15](../promises.md): a pass means it was reviewed, and a change never chooses how it is judged.

## Problem

Melian read a range's policy from its merge base when the head was not checked out. A merge base can be a commit the change made, once the base has merged an earlier part of it.

Example: a branch holds one commit that empties the list of checks in `melian.yaml`, and one that restores it. `main` merges both, so `main` was never at the first. Someone grows `feature` from that first commit. The merge base of `main...feature` is now the commit that names no check, and `melian review main...feature` printed `passed` after running none. `melian coverage` and `melian findings` trusted a record store that `main` does not.

## Choice

- A range's policy, lenses and standards come from the commit the base it names is at: `main`'s tip for `main...feature`. `review`, `coverage` and `findings` share it, through `ReviewSource.ofRange`. The diff still starts at the merge base.
- A range whose head is checked out still reads the working tree, since its author runs Melian. Three things Melian takes from the base even then come from the same commit: whether shared records count, the mutation check's settings, and the policy a coverage answer reads. The others are listed below.
- The base is read once, when the range is resolved, and the commit goes with the range, a pull request's included. Trust, policy and the history a basis is held to are all of that commit, though the branch moves. One lookup reads the branch again on purpose: a coverage answer counts the merge bases as they are now, and keeps every file owed when they no longer match the range's.
- A base that can no longer be read is refused. For the policy, Melian never falls back to the merge base.
- A name that several refs share is refused, with advice to write one in full, such as `refs/heads/main`. git reads a tag before a branch, so whoever pushes a tag named `main` would otherwise pick the policy. Melian asks git with its warning on, since a person's configuration can turn it off. The refusal covers both sides of a range, and a changeset read back from a store. One call to git gives both the commit and the warning, so no ref can change between the check and the read.
- A two-dot range reads the commit it read before. A three-dot range whose base is a commit's hash now reads that commit, not the merge base.

A pull request already works this way, so there is one rule for both. A range behind its base is judged by the newer policy, the one the change would merge under.

The other way was to refuse a range whose merge base the branch was never at. It adds a second rule, and shares the limit [issue #911](https://github.com/melian-agent/melian/issues/911) tracks.

## What it gives up

- A lens run's key holds the commit its standards were read from. When the named branch moves, even by an unrelated commit, a repeat of the same range asks every lens again, as a pull request's does. The coordinator chose to take that commit out of the key later, with [the parked fix on issue #921](https://github.com/melian-agent/melian/issues/921#issuecomment-8074855029).
- A mutation run's stored results are kept under the policy commit. So once the named branch moves, the next mutation run of a range that is not checked out starts cold, as a pull request's does.
- A coverage plan names its policy commit. So a plan made for a range is refused once the named branch moves, as a pull request's is, and is made again.
- A name that only a tag carries is still read as that tag, as git does, since `v1.0...HEAD` is a fair thing to write. So in a clone with no local `main`, `main...feature` names a pushed tag called `main`, where it would otherwise name nothing. Write `origin/main` there.

## What still reads the merge base

- For a checked-out range, Enola's rules. A commit the change made can so switch one off, though the base branch and the working tree both hold it. The commit has to be stored with the run and held in its key, so [issue #932](https://github.com/melian-agent/melian/issues/932) carries it.
- For a checked-out range, the probe settings and the writer trust that `review.ts` reads. They apply only when the person vouches for the head, on their own machine.
- The Stryker configuration a lens's `list_mutants` tool reads, for a range and a pull request alike. It decides which mutants the lens is shown, so it can hide one from the lens. The merge base sits in a stored task's input, so moving it is a change of its own.
- The Stryker configuration `melian mutants list` reads for a range. It lists mutants and judges nothing.
