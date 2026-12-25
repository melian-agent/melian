# [Pull request 678](https://github.com/melian-agent/melian/pull/678): round seven's fixes

The coordinator cleared four of round seven's findings for a fix ahead of the maintainer's read. Each fix started from a test that failed at the head before it, or, for a test gap, from a mutation the new test kills.

## The change

- 35593890a creates the dependency store with `--object-format=sha1`. Search names git's SHA-1 empty tree, so a user whose git makes new repositories sha256 could not search a dependency. Git 2.43 ignores `init.defaultObjectFormat`, so the test sets `GIT_DEFAULT_HASH=sha256`; it failed with `bad --attr-source` before the fix.
- fc237bafb gives the host's reason when git could not read one lockfile, even beside another lockfile that gives pins. Before it, those pins hid the failure, so a review memoised it, and a name the unread lockfile might pin read as not pinned.
- 1fac246fe tests that a fetch holds the packument and the archive to one deadline, though each answer alone fits it.
- a9974427c tests that a probing run asks again when only its prober could not read a dependency, though its planner read none.

The `.npmrc` size-boundary test, the registry URL's bound in the heading, and every finding on the error body and the Node floor wait on the maintainer.

## Mutants

`melian mutants list 45bb85f7f...a9974427c --json --all` lists 16 generated mutants. Each named test passed unmutated, collected exactly one test, and failed mutated. All 16 are killed. The forced-true mutant at `dependencies.ts:195` matters only with two distinct pins; "tells apart a name two ecosystems both pin, by ecosystem" kills it.
