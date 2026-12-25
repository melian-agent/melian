# The branch a range names judges it

Amends: [A basis's policy commit is on the base's history](2026-12-24-a-basis-policy-is-on-the-base-history.md), the policy a range's review with no basis is decided under

Status: the coordinator's choice of 2026-12-25 on [issue #913](https://github.com/melian-agent/melian/issues/913#issuecomment-8072971263), the first of the two ways that issue gives. It is not a ruling. It serves [promises 13 and 15](../promises.md): a pass means it was reviewed, and a change never chooses how it is judged.

## Problem

Melian read a range's policy from its merge base when the head was not checked out. A merge base can be a commit the change made, once the base has merged an earlier part of it.

Example: a branch holds one commit that empties the list of checks in `melian.yaml`, and one that restores it. `main` merges both, so `main` was never at the first. Someone grows `feature` from that first commit. The merge base of `main...feature` is now the commit that names no check, and `melian review main...feature` printed `passed` after running none. `melian coverage` and `melian findings` trusted a record store that `main` does not.

## Choice

- A range's policy, lenses and standards come from the commit the base it names is at: `main`'s tip for `main...feature`. `review`, `coverage` and `findings` share it, through `ReviewSource.ofRange`. The diff still starts at the merge base.
- A range whose head is checked out still reads the working tree, since its author runs Melian. What Melian takes from the base even then comes from the same commit: whether shared records count, the mutation check's settings, and the policy a coverage answer reads.
- A base that can no longer be read is refused. Melian never falls back to the merge base.
- A two-dot range, and a range whose base is a commit's hash, read the commit they read before.

A pull request already works this way, so there is one rule for both. A range behind its base is judged by the newer policy, the one the change would merge under.

The other way was to refuse a range whose merge base the branch was never at. It adds a second rule, and shares the limit [issue #911](https://github.com/melian-agent/melian/issues/911) tracks.

## What it gives up

- A lens run's key holds the commit its standards were read from. When the named branch moves, even by an unrelated commit, a repeat of the same range asks every lens again, as a pull request's does. The coordinator chose to take that commit out of the key later, with [the parked fix on issue #921](https://github.com/melian-agent/melian/issues/921#issuecomment-8074855029).
- For a checked-out range, the probe settings and the writer trust that `review.ts` reads still come from the merge base. They apply only when the person vouches for the head, on their own machine.
- `melian mutants list` still reads a range's Stryker configuration at the merge base. It lists mutants and judges nothing.
