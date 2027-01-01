# A package the change adds no longer blocks

For [issue #680](https://github.com/melian-agent/melian/issues/680). [The decision](../decisions/2027-01-02-a-package-the-change-adds-does-not-block.md) gives the rule and what it gives up.

- **One case, before and after.** A change adds `tar` to the lockfile and imports it, and the review's install has no `tar`. Before: a blocking `tsc/TS2307` that no commit could fix. Now: an advisory, `tsc/package-not-installed`, that says why it does not block and that nothing checked how the package is used.
- **What still blocks:** a misspelt package, one the base already had, a missing path inside an installed package, and one added where the importing file cannot reach it.
- **How tsc counts.** It ends a line at `\r`, U+2028 and U+2029 as well as `\n`, counts columns in UTF-16 units, and gives a byte order mark no column. Counting lines any other way would let a change plant a name for Melian to read in place of the one tsc could not find. `added-packages.test.ts` runs the real tsc on each.
