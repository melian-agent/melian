# A file is read under its own folder's level

Choice: a review records, for each file it read, the hash of that file's own rules, its folder's level for the lens included. Whether the lens looked hard enough is a separate test, which the reader makes: the run's level must meet the folder's least level.

Amends: [the own-standards decision](2026-12-12-a-file-digest-names-its-own-standards.md), which files of a review state a policy

Status: active, for [issue #962](https://github.com/melian-agent/melian/issues/962). The coordinator asked for the fix on 27 December 2026. It is not a ruling. It serves promises 7 and 13 of [what Melian promises](../promises.md).

## Problem

A folder's `melian.yaml` can set the level a lens runs at there. Example: the root sets none, and `pay/melian.yaml` asks for at least `deep` on `correctness`. A change to `pay/c.ts` runs the lens at `deep`, and the lens reads the whole file.

The review then left the file's hash out, because the hash under the folder's level differs from the hash under the root's. So no review could ever cover the file. Each review of what was owed read it again, and a status decided from the shared records could never turn green.

## Why the old rule was there

[Issue #770](https://github.com/melian-agent/melian/issues/770) wrote it on 12 December 2026. At that time the hash took the lens, its route and its neighbours from the file's nearest `melian.yaml`, while the review took them from the root's. The two could differ in each, and a file could be counted as read by a model it was never read by. The old rule compared the whole hash both ways, so that no field could be missed.

[Pull request #785](https://github.com/melian-agent/melian/pull/785) then had the hash take all of those from the review's own selection. After it, only the level still came from the folder. The review takes its level from the folder too: it runs each lens at the highest least level among the files it covers. So the comparison could only fail where the review had done as the folder asked.

## What still leaves a file owed

- **A run below the folder's least level.** The reader gives the reason `level`.
- **A level changed since the review**, the folder's or one it takes from the root. The hash holds both ends of the range, so it moves.
- **Another folder's variant of the lens.** Each variant has its own hash.
- **A level the change itself sets.** The rules come from the base, so it changes nothing until it lands.

A lens a folder turns off with `enabled: false` still runs there, since only the root's settings choose the lenses. The file counts as read, because it was.

## What this gives up

Nothing is counted that was not read. A file in such a folder that an earlier Melian reviewed holds no hash, so it is read once more.
