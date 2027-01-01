# A package the change adds does not block for a missing install

Status: ruled by the maintainer on 26 December 2026, his time, in the coordinator's session, and [recorded on issue #680](https://github.com/melian-agent/melian/issues/680#issuecomment-8072500616): a "module not found" error for a package the change itself adds does not block, and the review says so. The pull request's own CI installs the package and checks it, and the review never installs what the change names. That the lockfiles decide which packages those are is the coordinator's. How the review says it is the builder's.

## Problem

Melian type-checks a change with the packages already installed where it runs. A `melian round` runs on the default branch's install, so a package the change adds is not there. tsc cannot find it, and each import of it was a blocking error that no commit could fix.

Example: [pull request #678](https://github.com/melian-agent/melian/pull/678) added `tar`. Its round blocked on the two imports of it, while `tsc` passed in its own CI.

## Choice

1. **Such an error gets a rule of its own,** `tsc/package-not-installed`, at `P3`. It is an advisory, and says why it does not block and what was not checked. Every place that shows a finding builds a tsc finding's words from its rule, so each says the same.
2. **Three things must hold,** or the error blocks as before:
   - The head's `package-lock.json` has the package in a folder the importing file can reach.
   - The base's has it in none of them.
   - The install has it in none of them.
3. **The package's name comes from the head's source,** at the line and column tsc gave. tsc's message quotes the name too, but Melian does not act on a tool's text.
4. **Where Melian cannot tell, the error blocks.** That covers a lockfile it cannot read, a name written with an escape, and a repository that uses yarn, pnpm or bun. It covers an `npm-shrinkwrap.json` too: npm reads one in place of `package-lock.json`, and a change to it draws no policy notice.

A change to `package-lock.json` still draws its policy notice, so a person reads which packages a change adds.

## What it gives up

- **Nothing in the review checks how the change uses the new package.** tsc treats all of it as `any`. Only the pull request's own CI can tell, and Melian does not ask whether it has one.
- **An error the missing package causes elsewhere still blocks.** Example: in `list((entry) => entry)`, where `list` comes from the new package, tsc says `entry` has no type. The ruling covers the missing module alone, and the coordinator left this blocking on 1 January 2027 until a pull request meets it. A person can dismiss such a finding with a reason.
- **A newer version of a package already there still blocks,** where the change imports a part only the newer version has.
- **A package that only brings types, such as `@types/node`, still blocks,** since no import names it.

## Alternatives

- **Install what the change names.** It lets the change choose code for the review's machine. The ruling refuses it.
- **Skip the type check when the lockfiles differ.** It would hide every other type error in the change.
- **Drop the error and leave a note.** A review shows its notes only when asked.
