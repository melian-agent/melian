# One published package, `melian`

Amends: [The published package carries sandbox-runtime, with zod 4](2027-01-01-the-published-package-carries-sandbox-runtime.md), which package carries it, where it lies, how the package is made and compared, and what Yarn and an audit see

The maintainer ruled on 2 January 2027, his time, in the coordinator's session, [recorded on issue #1031](https://github.com/melian-agent/melian/issues/1031#issuecomment-8297448219): Melian is published as `melian`, with the channels `next` and `latest` and no second name. That one package holds the rest is [the plan](https://github.com/melian-agent/melian/issues/1031#issuecomment-8297461212) the coordinator agreed.

## Problem

The command needs five other packages of this repository. Published apart, they would be six releases that must all arrive, each to be trusted and taken back by itself. A release that failed half way would leave a command asking for a package that does not exist.

## Decision

**`npm run pack -- <folder>` makes one package.** It holds the command, the five packages, and sandbox-runtime. None of the six is published by us.

**They lie in `dist/node_modules`, where npm does not count them as bundled.** Node finds them there, since it looks in any `node_modules` above a file. Problem: a first form put them in the package's own `node_modules`, with `bundleDependencies`. npm then leaves each other package it nests there as an empty folder. A global install nests them all, so `npm install --global melian` gave a command that could not start, or failed. Every version of npm we tried did so, from 10.9 to 12.2.

**Its manifest names everything they need,** at the exact versions this repository uses. That covers sandbox-runtime's four packages, with zod 4 where it asks for zod 3. So npm installs those, and its audit sees them. Nothing in sandbox-runtime changes. Packing fails when two packages inside ask for two versions of one package.

**It is packed from a fresh copy of the commit,** installed from the lockfile, where npm checks each package's hash. Nothing else a checkout holds can get in: a change in no commit, what an older build left, or a file in its `node_modules`. Packing refuses a commit that holds a link, whose target could be any file on the machine. The commit is written in the package, as npm's own `gitHead`. The script then compares each file's bytes with what went in, and whether it can be run. It allows one difference, the package's own `package.json`, which must be exactly as it wrote it. It does not ask git, as a first form did: review after review found another setting by which git hides a changed line ending.

**The version is given to the pack,** `--version 0.1.0-next.20270103.1`. The repository keeps `0.0.0`, so a daily release needs no commit.

**Nothing in the repository can be published by mistake.** All eight packages keep `"private": true`, which npm refuses. Only the packed one lacks it, with the scripts and development dependencies it does not need.

**One script tries the package as a user would,** `scripts/try-package.sh`, in CI and before a release. It installs the package for the whole machine, audits it in an empty project, runs a real probe, and runs the same review twice with a stand-in for the model. The second must reuse what the first found: a saved result is keyed by Melian's own install, which a package in a new shape could have broken.

**People install it for their machine, and not with `npx` in a project.** `npx` runs the project's own copy when it has one, and reads the project's `.npmrc`, so a change under review could choose its own reviewer.

## What this gives up

- **A user's `npm audit` does not see sandbox-runtime itself.** Ours does, on every pull request, and a fix to it reaches users in a Melian release.
- **Yarn is not supported.** Yarn 1 installs the package, but gives Pi two versions of one of its own packages, and the command does not start. npm and pnpm do not.
- **Nobody can use one of the five alone.** None has a stable interface to offer yet.

## Rejected

| Way | Why not |
| --- | --- |
| Publish all six | Above. |
| `bundleDependencies` | Above. Bundling everything would avoid npm's fault, but Biome and TypeScript have a build for each kind of machine, and the package would hold only the packing machine's. |
| Compile everything into one file | Melian reads its lenses, tool list and sandbox helpers from files beside its code, and keys its results by the packages installed. |
| Pack the working folder, and check it is clean | Built first. Git does not show an ignored file, and `dist` is one, so what an older build left was shipped. |
| Keep the version in the repository | Each daily release would need a commit to `main`. |
