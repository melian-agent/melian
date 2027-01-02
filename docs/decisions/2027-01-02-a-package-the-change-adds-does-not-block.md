# A package the change adds does not block for a missing install

Amends: [Melian stores no Biome or tsc text](2026-11-06-static-configuration-stays-in-the-checkout.md), that a tsc finding keeps tsc's own code: a module of a package the change adds takes Melian's rule in its place. So an entry in `melian.yaml` for `tsc/TS2307` does not govern it. It can have an entry of its own.

Status: ruled by the maintainer on 26 December 2026, his time, in the coordinator's session, and [recorded on issue #680](https://github.com/melian-agent/melian/issues/680#issuecomment-8072500616): a "module not found" error for a package the change itself adds does not block, and the review says so. The pull request's own CI installs the package and checks it, and the review never installs what the change names. That the lockfiles decide which packages those are is the coordinator's. How the review says it is the builder's.

## Problem

Melian type-checks a change with the packages already installed where it runs. A `melian round` runs on the default branch's install, so a package the change adds is not there. tsc cannot find it, and each import of it was a blocking error that no commit could fix.

Example: [pull request #678](https://github.com/melian-agent/melian/pull/678) added `tar`. Its round blocked on the two imports of it, while `tsc` passed in its own CI.

## Choice

1. **Such an error gets a rule of its own,** `tsc/package-not-installed`, at `P3`. By default that is an advisory. It says why, and what was not checked. Every place that shows a finding builds a tsc finding's words from its rule, so each says the same.
2. **The `melian round` comment counts the lines that hold one.** It lists no other advisory, and this one says what the round could not check.
3. **Three things must hold,** or the error blocks as before:
   - The head's `package-lock.json` has the package in a folder the importing file can reach.
   - The base's has it in none of them.
   - The install has it in none of them, nor does any folder above the one tsc runs in. Nothing records what such a folder holds, so while one has a `node_modules`, no later review reuses the check's result.
4. **A package that brings types alone counts under the name its types are for.** `@types/aws-lambda` answers an import of `aws-lambda`.
5. **The package's name comes from the head's source,** at the line and column tsc gave. tsc's message quotes the name too, but Melian does not act on a tool's text.
6. **Where Melian cannot tell, the error blocks.** That covers:
   - a lockfile it cannot read, or an entry in it that describes no package
   - another lockfile beside it: `npm-shrinkwrap.json`, or one of yarn's, pnpm's or bun's
   - a look at the install that fails
   - a name written with an escape, a path that climbs such as `tar/../x`, or a name that the `paths` of the importing file's own project gives
   - a source file that is a link, is over 4 MiB, or is not all UTF-8
   - a change that holds a file whose name could pass one file's error off as another's, such as `a.ts(1,1): error TS2307: b.ts`

A change to `package-lock.json` still draws its policy notice, so a person reads which packages a change adds.

## What it gives up

- **Nothing in the review checks how the change uses the new package.** tsc treats all of it as `any`. Only the pull request's own CI can tell, and Melian does not ask whether it has one.
- **An error the missing package causes elsewhere still blocks.** Example: in `list((entry) => entry)`, where `list` comes from the new package, tsc says `entry` has no type. The ruling covers the missing module alone, and the coordinator left this blocking on 1 January 2027 until a pull request meets it. A person can dismiss such a finding with a reason.
- **So does an error for a package the source does not name.** A project that turns on `importHelpers` needs `tslib`, one that compiles JSX needs its runtime, and `types` in a `tsconfig.json` can name a package such as `@types/node`.
- **A newer version of a package already there still blocks,** where the change imports a part only the newer version has.

## Alternatives

- **Install what the change names.** It lets the change choose code for the review's machine. The ruling refuses it.
- **Skip the type check when the lockfiles differ.** It would hide every other type error in the change.
- **Drop the error and leave a note.** A review shows its notes only when asked.
