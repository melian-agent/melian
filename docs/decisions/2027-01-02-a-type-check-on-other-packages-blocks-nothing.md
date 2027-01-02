# A type check on other packages than the change asks for blocks nothing

Amends: [Melian stores no Biome or tsc text](2026-11-06-static-configuration-stays-in-the-checkout.md), that a tsc finding keeps its severity: where tsc ran on other packages, none is above `P3`

Status: ruled by the maintainer on 2 January 2027, his time, in the coordinator's session, and [recorded on pull request #1035](https://github.com/melian-agent/melian/pull/1035#issuecomment-8296864724): "All as recommended" on "680 simpler rule". It takes the place of his ruling of 26 December 2026 on [issue #680](https://github.com/melian-agent/melian/issues/680#issuecomment-8072500616), for a wider one. How the code tells which packages are installed, and how the review says it, are the builder's.

## Problem

Melian type-checks a change with the packages already installed where it runs. It never installs what a change names, since that would let the change choose code for the review's machine. So where a change alters a lockfile, tsc reads the wrong packages, and its errors can be about them and not about the change.

Example: [pull request #678](https://github.com/melian-agent/melian/pull/678) added `tar`. Its `melian round`, which runs on the default branch's install, blocked on the two imports of it. No commit could fix that, and `tsc` passed in the pull request's own CI.

## Choice

1. **When a change alters a lockfile, and the packages installed are not the ones it asks for, no finding of `static.tsc` blocks.** Each is still shown, at `P3`, which is an advisory by default.
2. **The review says so,** in a finding on the lockfile, `tsc/other-packages`. It says so even where tsc found nothing, since an error can be missing too. The `melian round` comment says it as well, though it lists no other advisory.
3. **It holds for every package manager:** `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock` and `bun.lockb`, at the root. A lockfile in another folder decides nothing about the packages installed at the root, which are the ones tsc reads.
4. **A change to any of them, in any folder, draws the notice `package-lock.json` drew before,** which blocks until a person has read it. Otherwise a change could switch off its own type check unseen.
5. **Where the right packages are installed, a type error blocks as before.** They are when the checkout the review runs from has the same lockfile as the change, and has something installed.
6. **Where the two lockfiles cannot be compared, a type error blocks as before.**
7. **The keys that say which install a check ran on now hold `npm-shrinkwrap.json` too,** since the rule reads it. They held the other lockfiles. So each kept check run, and each kept set of mutation results, is made once more.

## What it gives up

- **A real type error in a change that also alters a lockfile blocks only in the repository's own CI.** That was about 1 pull request in 14 here. Melian does not ask whether a repository has such a CI.
- **The lockfile stands for the install.** Someone who pulls a new lockfile and does not install it gets errors about the old packages, and they block, as before.
- **A project that changes what `P3` or `static.tsc` requires keeps its own rule,** so a type error can still block there.
- **A team on Yarn, pnpm or Bun now reads a notice for each change to its lockfile,** as a team on npm did.

## Alternatives

- **Let pass only a missing module of a package the change adds.** It was built first, and [the reviews](https://github.com/melian-agent/melian/pull/1035#issuecomment-8295339428) found more than twenty cases to tell apart. It helped npm alone, and left the other errors the wrong packages cause.
- **Install what the change names.** The change would choose code for the review's machine.
- **Skip the type check.** A person would no longer see which errors it found.
