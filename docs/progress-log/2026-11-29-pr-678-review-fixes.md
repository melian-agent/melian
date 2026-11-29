# [Pull request 678](https://github.com/melian-agent/melian/pull/678): fixes from the first head's reviews

Three reviews read the first head, da45dce02: a `melian round` workflow run, a host round from the branch's own build, and the review of record. By the maintainer's ruling of 2026-11-29 the pull request has no Codex review.

## Fixes

Each fix began with a test that failed at the commit before it, for the reported reason, and passed after.

- 849afeef2: Melian checks a lockfile's hash against the bytes itself, since pacote checks only the registry's `sha512`. A `sha1` or `md5` match is served unvouched. Round findings df146c07 and c1ac11a8.
- 202aa524e: an npm alias is pinned by the package it installs, the entry's `name`. Round finding 085d5c5b; review of record R3.
- f1a117f6a: a version's own copy is served before a copy another package bundles. Round finding 9d2affb2; review of record R4.
- 649da8583: the pipeline guideline names `dependency` among the untrusted labels. Round finding 9d842ab7.
- 0d30f24ac: a pin's version is quoted where the heading names it. Round finding 0303f97b.
- 0b17cae4a: lens and verifier runs key on the npm adapter's code. Round findings 156f4d52 and 9fa32f06.
- 2b6025c9d: a test for each transient reason that had none. Round finding c1fd1ad8.
- f991f3657: a registry line from the head's `.npmrc` applies only over `https://`. Round finding 24a4659d; review of record R1.
- 849c2fb4d: the store is made once, aside and renamed into place, so concurrent fetches no longer race on git's config lock. Round finding 89ce91a4; review of record R2.
- 3cafc6950: git failing to read the head's lockfile is a reason of the host's, `lockfileUnreadByGit`, and a run that met it records `lockfile` as unread. Round finding 0b30550f.
- 02bf2dcee: the copied `.npmrc` is readable by the user alone. [Issue #681](https://github.com/melian-agent/melian/issues/681) sweeps a folder a killed fetch leaves. Round finding 12e81c5b.

## Mutants

`melian mutants list da45dce02...70842f185 --json --all` lists 196 mutants, none omitted: 155 generated and 41 ignored by configuration.

- 151 are killed. Each ran against one named test that passed unmutated, with exactly one test collected, and failed with the mutant. Four of them needed a stronger test, added in 70842f185: a strict match on `find`'s answer, the run's whole `spend`, and `transient()` beside a source that gives pins.
- 4 are equivalent, each with its reason in the inventory. One swaps `some` for `every` over a list of one pattern. Three are in the store's creation, where a failed rename with no store leaves the next git command to fail with the same `registryError`.

The rows are in `2026-11-29-pr-678-review-fixes-mutants.json`, and the runs in `-mutant-runs.json` beside this entry.
