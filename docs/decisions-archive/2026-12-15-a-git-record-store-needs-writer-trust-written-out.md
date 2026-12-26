# A git record store needs writer trust written out

Amends: [the shared-record decision](2026-11-13-shared-record-behind-a-store-port.md), its rule that a branch of the repository takes `trust.writers` at its default

Status: the maintainer ruled on 2026-12-15, in the coordinator's session, choosing the strict reading the coordinator recommended. The coordinator recorded it on [pull request #808](https://github.com/melian-agent/melian/pull/808#issuecomment-7722633008).

## Problem

The shared-record decision says a store's writers are the repository's writers, that a branch of the repository has this by construction, and that only that adapter takes `trust.writers` at its default, which is `true`. `melian coverage --records git:<remote>` reads `melian/state` from a remote of the clone, which is that adapter. Yet it counts the branch's records only when the base's root `melian.yaml` writes `trust.writers: true` out, as it does for a `dir:` store.

A Melian round on pull request #808 (finding 7d226852e5167b66) said the code contradicted the decision. For example, a repository that leaves `trust.writers` out and holds records on `origin`'s `melian/state` gets "does not set trust.writers: true" from `--records git:origin`, and no plan.

## Rule

A `git:` record store counts its records only when the base's root `melian.yaml` writes `trust.writers: true` out, as every other store does. A setting left out, or written as `false`, refuses the store before it is read. The code already does this; this decision makes it the rule.

## Why

One written line shows the repository meant to trust the records its writers leave on the branch. A default says nothing about what a repository chose. It applies just as much to a repository that has never thought about shared records, and the default could change. Counting a record lets a lens skip a file, so the repository should opt in, and opting in costs one line.

## What changes

`docs/design.md` and the core guideline say the `git:` store needs the setting written out. The default of `trust.writers` stays `true` for everything else it governs, such as a writer's commit status.
