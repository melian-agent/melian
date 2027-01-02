# A package the change adds no longer blocks

For [issue #680](https://github.com/melian-agent/melian/issues/680). [The decision](../decisions/2027-01-02-a-package-the-change-adds-does-not-block.md) gives the rule and what it gives up.

- **One case, before and after.** A change adds `tar` to the lockfile and imports it, and the review's install has no `tar`. Before: a blocking `tsc/TS2307` that no commit could fix. Now: an advisory, `tsc/package-not-installed`, that says why it does not block and that nothing checked how the package is used.
- **What still blocks:** a misspelt package, one the base already had, a missing path inside an installed package, and one added where the importing file cannot reach it.
- **How tsc counts.** It ends a line at `\r`, U+2028 and U+2029 as well as `\n`. It counts columns in UTF-16 units, and gives a byte order mark no column. Counting any other way would let a change plant a name for Melian to read in place of the one tsc could not find. `added-packages.test.ts` runs the real tsc on each.
- **What the first reviews changed.** Each of these let an error through that should block, or blocked one that should not:
  - A file named `decoy.ts(1,16): error TS2307: x.ts` passed its own type error off as a missing package in `decoy.ts`.
  - A look at the install that failed counted as no package there.
  - A lockfile entry of `null` counted as a package, and a lockfile of `null` failed the whole check.
  - A lockfile of another package manager, a path such as `tar/../x`, a `paths` alias and a UTF-16 file were each read as if they were plain.
  - A package that only brings types still blocked, and the `melian round` comment never said that an import went unchecked.
- **What the round on those fixes changed.** It found nothing let through. A name in `paths` held back every import that began with it, in every project of a solution, and now matches as tsc reads it. The comment counted imports, where two on one line are one finding, and now counts lines. A `node_modules` above the temporary folder was not in the key that decides whether a check's result is reused.
- **Mutants:** 235 of the change's code, in [the inventory](2027-01-02-issue-680-added-packages-mutants.json), each run by hand against its one named test, which passed unmutated first. 231 are killed and 4 are equivalent. The runs were at `b065499a2`, and the 71 in core at `32aee24cb`, whose code and tests have not changed since.
- **`static.ts` by hand.** The lister leaves that file out, since it sends signals. Twelve mutants of its new lines were made by hand, and each fails its named test. They cover which commit is looked at, what is unreadable or missing, a look at the install that fails, and the names `paths` gives.
