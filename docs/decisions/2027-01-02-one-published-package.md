# One published package, `melian`

Amends: [The published package carries sandbox-runtime, with zod 4](2027-01-01-the-published-package-carries-sandbox-runtime.md), which package carries the copy, which script puts it there, and what Yarn does

The maintainer ruled on 2 January 2027, his time, in the coordinator's session, [recorded on issue #1031](https://github.com/melian-agent/melian/issues/1031#issuecomment-8297448219): Melian is published as `melian`, with the channels `next` and `latest` and no second name. That one package holds the rest is [the plan](https://github.com/melian-agent/melian/issues/1031#issuecomment-8297461212) the coordinator agreed.

## Problem

The command needs five other packages of this repository. Published apart, they would be six releases that must all arrive, each to be trusted and taken back by itself. A release that failed half way would leave a command asking for a package that does not exist.

## Decision

**`npm run pack -- <folder>` makes one package.** It holds the command, the five packages under its `node_modules`, and the copy of sandbox-runtime, as npm's `bundleDependencies` does. None of the five has a name of its own on npm.

**Its manifest names everything those five need,** at the same exact versions, since pnpm gives a package only what its own manifest names. Packing fails when two of them ask for two versions of one package.

**Git compares the result with what went in,** as it did for the sandbox copy: what our build packed, what npm installed, and our licence. It allows the same three differences, and both changed manifests must be exactly what the script wrote.

**The version is given to the pack,** `--version 0.1.0-next.20270103.1`, and written in with the commit, as npm's own `gitHead`. The repository keeps `0.0.0`, so a daily release needs no commit. Packing a release fails when the checkout holds a change that is in no commit.

**Nothing in the repository can be published by mistake.** All eight packages keep `"private": true`, which npm refuses. Only the packed one lacks it, with the scripts and development dependencies it does not need.

**One script tries the package as a user would,** `scripts/try-package.sh`, in CI and before a release. It installs and audits the package, runs a real probe, and runs the same review twice with a stand-in for the model. The second must reuse what the first found: a saved result is keyed by Melian's own install, which a package in a new shape could have broken.

## What this gives up

- **Yarn cannot install it.** Yarn 1 and Yarn 4 ask npm for the five packages by name though they are inside, and find none. The names are in our own npm organisation, so nobody else can answer. npm, `npx` and pnpm install it. Leaving the five out of `dependencies` does not help: npm then leaves them out of the package. Yarn could only matter to a project that takes Melian as a dependency, which the README says not to do, since a change could then alter the reviewer that judges it.
- **Nobody can use one of the five alone.** None has a stable interface to offer yet.

## Rejected

| Way | Why not |
| --- | --- |
| Publish all six | Above. |
| Compile everything into one file | Melian reads its lenses, tool list and sandbox helpers from files beside its code, and keys its results by the packages installed. |
| Keep the version in the repository | Each daily release would need a commit to `main`. |
