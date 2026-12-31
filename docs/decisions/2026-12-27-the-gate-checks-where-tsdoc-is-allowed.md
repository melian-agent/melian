# The gate checks where TSDoc is allowed

Status: a builder's choice for [issue #967](https://github.com/melian-agent/melian/issues/967), which the coordinator opened on 27 December 2026. It serves [promises 7 and 19](../promises.md).

## Problem

`AGENTS.md` allows TSDoc on a package's exported API and nowhere else. No tool checked it, so the conventions reviewer reported each breach, and a second model checked each report. In [the test of 27 December](https://github.com/melian-agent/melian/issues/957#issuecomment-8129053089), 116 of the 178 lines it reported were this one rule.

## Choice

`scripts/check-tsdoc.mjs` finds each TSDoc comment on code no package exports, and its test fails the gate on one.

- **The compiler says what is exported.** The check asks TypeScript for the exports of every entry point a `package.json` names. So a name exported from its own file, but from no entry point, is internal, and one exported under another name is not.
- **A member is as its owner is.** A field of an exported type may carry TSDoc, and so may one that type takes from a type no package exports. The compiler lists an exported type's members, so where the text sits decides nothing. A private member may not, nor may anything inside a function, even when an exported type is made from what it returns.
- **Old breaches are on a list,** `.tsdoc-internals.json`, 429 of them in 70 files. The test fails when the code breaks the rule in a place the list lacks, and when an entry no longer applies. It also fails on an entry that `main`'s copy of the list lacks, so the list can only shrink. A file that moves therefore has its breaches fixed. Take a name off when you fix it, and add none.
- **A reviewer is told to leave the rule out,** in the line of `AGENTS.md` that states it, for the code the check sees and no other.

## What it does not see

- Code outside `packages/*/src` and `packages/*/test`, such as `scripts/`, and JavaScript, which `tsconfig.json` leaves out. A review still covers these.
- A comment on an object passed to a call in an exported constant's value. It reads as part of the constant, and passes.
- An index or call signature that an exported type takes from a type no package exports. The compiler lists it as no member, so a comment on it fails the check. None has one today.
- A new breach under the name of an old one, in the same file, once the old one is fixed.
- A `/** */` block the compiler attaches to nothing, such as one at the end of a file.

## The other way

A Biome plugin sees one file, and matches syntax, not comments. It cannot know what a package exports.
