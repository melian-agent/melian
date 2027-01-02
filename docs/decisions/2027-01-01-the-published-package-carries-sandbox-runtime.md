# The published package carries sandbox-runtime, with zod 4

Status: the coordinator's choice of approach on 2027-01-01, for [issue #293](https://github.com/melian-agent/melian/issues/293#issuecomment-8292768646). The maintainer had ruled that the first publish waits for this issue. Publishing stays the maintainer's decision.

## Problem

Melian's probes run under `@anthropic-ai/sandbox-runtime`, which asks for zod `^3.25.0`. Every zod before 4.6.6 has a high advisory, [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). Our root `package.json` overrides that with zod 4.6.7, and npm applies an override to the root project alone. So our own audit passed, and a stranger who installed our tarballs got zod 3.25.76 and a failed `npm audit --audit-level=high`.

## Decision

`npm run pack` puts a copy of sandbox-runtime, and of the four packages it needs, inside the pipeline package's tarball, as npm's `bundleDependencies` does. One thing in the copy changes: the version of zod that sandbox-runtime's `package.json` asks for. A NOTICE in the package names the five packages, whose licences lie in their folders, and the change.

**The copy comes from a fresh install.** The script takes our manifests, our `.npmrc` and the lockfile to a temporary folder, and runs `npm ci --ignore-scripts` there. npm checks each package against the lockfile's hash as it installs it. The checkout's own `node_modules` is never read.

**Git compares the finished tarball with what went in:** the install, and the pipeline package our own build packed, before either is edited. It compares each file's bytes and whether it can be run. Three differences are allowed, by an exact list: the NOTICE, our own `package.json`, and sandbox-runtime's, which must be equal once parsed but for the zod it asks for. Anything else fails the pack. Git reads no settings but its own defaults, since one could hide a changed line ending.

**A release appears whole or not at all.** Every tarball is made in a folder beside the release's, which then takes its name. That fails when the release folder holds anything.

Packing also fails once sandbox-runtime accepts the locked zod, since the copy then has no purpose, and when it no longer names a range for zod among its dependencies, since a person must then look again.

CI installs the tarballs into an empty project and runs `npm audit --audit-level=high` there.

## What it does not do

**It clears the audit. It does not change the code that runs.** The flaw is that zod reads every item of a list that is already too long. Release 4.6.6 fixed that in zod's new code alone. sandbox-runtime imports `zod/v3`, the old code, which zod 4 still ships. Given 100,000 items and a limit of 10, `zod/v3` read all 100,000 in 3.25.76 and in 4.6.7.

**Melian does not reach the flaw.** sandbox-runtime 0.0.81 has zod check data in two places: its own command line, and a helper that asks another program to approve requests. Melian uses neither. One of its settings does limit a list's length, a range of ports given as two numbers, so Melian must not have sandbox-runtime check settings that someone else wrote. With zod changed to record each check, our ten sandbox test files, 335 tests with real sandboxes on Linux, loaded it and never had it check anything.

**zod 4 works there.** sandbox-runtime's source says it imports `zod/v3` so that zod 4 may be installed. Those tests passed on both versions, and its settings check gave the same answer on both for 2,101 inputs.

## When the copy goes

When sandbox-runtime releases a version that accepts zod 4. Others have asked for it, in [its issue 778](https://github.com/anthropics/sandbox-runtime/issues/778) and [its issue 843](https://github.com/anthropics/sandbox-runtime/issues/843), and [its pull request 832](https://github.com/anthropics/sandbox-runtime/pull/832) is open. The upgrade to it makes packing fail and say so. Remove `scripts/carry-sandbox-runtime.mjs` and the override then, and keep the audit in CI.

## Rejected

| Way | Why not |
| --- | --- |
| Copy from the checkout's `node_modules`, and check it | Built first. Four rounds of review each found another way for odd local content to pass: a missing package, a linked folder, a pipe, an unreadable file. npm's own check makes all of them impossible. |
| The copy with no line changed | The audit passes, but `npm ls` reports an invalid zod in every user's project. |
| Publish a renamed sandbox-runtime of our own | A second package to publish at each upgrade, and our build could not install it before it was published. |
| Ship a lockfile with the CLI | pnpm and Yarn ignore it, and it fixes the version of every dependency. |
| Compile sandbox-runtime into our code | It would hide zod from `npm audit`, so the next advisory would go unseen. |
| Wait for sandbox-runtime | No date, and its three releases since 0.0.81 did not change the range. |

## What is still trusted

npm itself, the lockfile, and the machine while it packs. Someone who can write to its temporary or release folder during a pack can change what is released, and could as well replace the finished tarball.

## What this gives up

- **A fix to one of the five packages reaches users only in a Melian release.** `npm audit` still sees each of them.
- **The tarball grows** from 1.4 MB to 8.0 MB. Users download most of that today as sandbox-runtime itself.
- **Yarn 1 installs an unused zod 3 beside the copy,** so its audit may still name it. npm and pnpm do not.
- **Only `npm run pack` adds the copy.** A package published from its folder lacks it.
