# Issue 728: a repository tells its prober how to run things

[Issue #728](https://github.com/melian-agent/melian/issues/728). A lens file's `## For the prober` section reaches the prober's instructions, read from the base, as [the decision](../decisions/2026-12-06-a-lens-file-tells-its-prober-how-to-run-things.md) records.

- Core parses the section once, where a lens file loads, with `mdast-util-from-markdown` 2.1.0, the release `packages/decisions` already pins. The lockfile gains no package and changes no version.
- The prober's instructions carry the section after Melian's wording and before the policy, so a changed section probes afresh.
- The Vitest sentence left core's tests wording for `.melian/lenses/tests/LENS.md`. No prober on this repository reads it there yet, since the tests lens does not probe; it is still where the repository's own test runner belongs.
- `.melian/lenses/trust-boundary-probes/LENS.md` gives a worked script that imports the checkout's source by absolute path.
- The tests and trust-boundary-probes lenses get new versions, and every probing run, the tests prober's included, is asked again once.

Mutation proof: [the inventory](2026-12-06-issue-728-prober-section-mutants.json) lists all 92 mutants Stryker would try over `998d65f44...HEAD`. Each of 75 was run alone against its named test, which passed on the unmutated head and failed with the mutant. Two are equivalent: only an mdast heading has a depth, so a type check before a depth check decides nothing. Fifteen are string literals the Stryker configuration excludes. The first pass left six alive: three it had sent to the wrong test, one equivalent, and two that a key holding `undefined` hid from `toHaveProperty`, which now read `Object.keys`.

Fix pass after the first three reviews, on 958bd4a60: Melian's heading over the section no longer says the text was written at the base, since a range the reviewer has checked out reads lens files from the worktree. That change to the shared probing lines moves the probing key once more, so every probing run is asked again once more.

Fix for the round on c278558e2 ([run 47675554004](https://github.com/melian-agent/melian/actions/runs/47675554004)), 6d329d472: a lens body of `*_` or `> ` repeated to the size bound took the Markdown parser 3 to 37 seconds, and every review loads the head's lens files. The section's parse now turns emphasis and block quotes off, since neither can make a top-level heading. The new test failed first on all three bodies it then tried, at 36,590, 3,275 and 10,868 ms against a 1,500 ms bound, and passes now. [Its inventory](2026-12-06-issue-728-prober-section-fix-mutants.json) lists the commit's eight mutants: each of the five generated ones fails that test, and three are string literals Stryker's configuration ignores.
