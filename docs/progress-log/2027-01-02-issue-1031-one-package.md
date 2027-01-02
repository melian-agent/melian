# `npm run pack` makes the one package a release will publish

The first of two pull requests for [issue #1031](https://github.com/melian-agent/melian/issues/1031). It publishes nothing. The [decision](../decisions/2027-01-02-one-published-package.md) says why.

- **Before,** `npm run pack` wrote eight files, and a person installed six together. **After,** it writes `melian-<version>.tgz`, 7.7 MB, and installing that gives the command.
- `packages/cli` is now named `melian`. Its folder stays.
- `scripts/pack.mjs` does it all, from a fresh copy of the commit. `scripts/carry-sandbox-runtime.mjs` is gone, since nothing in sandbox-runtime is changed any more.
- `scripts/try-package.sh` holds what CI's publish step did. It now installs the package for the whole machine, and runs two whole reviews with a stand-in for the model. The release workflow will run it too.
- [Your first review](../first-review.md) still asked for Node 24, which Melian refuses since [pull request #1039](https://github.com/melian-agent/melian/pull/1039). It now asks for 26.13.

**What the first reviews found, at 7e9a09d0a.** The Claude review of record installed the package as the README said, and the command did not start: npm leaves folders empty beside bundled packages. CI had only installed it in an empty project. It also showed that a pack shipped files an older build had left. Both came from building on what was at hand, a checkout and npm's own way to bundle, and both answers took code away. The other findings went with them, such as a release that named the wrong commit.

**Tried by hand on the real package:** npm 11.10, 11.19 and 12.2 install it for the whole machine, and npm and pnpm install it in a project, one with clashing versions of semver, yaml and zod included.

Issue #1050's entry counts nine tests that delete a git object. There are ten, and an eleventh moves one.

**What two later rounds found.** A commit could hold a link to any file on the machine, so packing refuses one that holds a link. And the last comparison asked git, where one setting after another could hide a changed line ending: the user's, the system's, a repository around the folder, then an attributes file. The script now compares the bytes itself.

**Files that guard trust:** `scripts/pack.mjs`. [The inventory](2027-01-02-issue-1031-one-package-mutants.json) lists 145 mutants, and each was run by hand against its named test, which failed. `scripts/try-package.sh` is a shell script, which the enumerator does not read: its tests run it on a stand-in package for each way it can fail.
