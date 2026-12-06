# Issue 728: a repository tells its prober how to run things

[Issue #728](https://github.com/melian-agent/melian/issues/728). A lens file's `## For the prober` section reaches the prober's instructions, read from the base, as [the decision](../decisions/2026-12-06-a-lens-file-tells-its-prober-how-to-run-things.md) records.

- Core parses the section once, where a lens file loads, with `mdast-util-from-markdown` 2.1.0, the release `packages/decisions` already pins. The lockfile gains no package and changes no version.
- The prober's instructions carry the section after Melian's wording and before the policy, so a changed section probes afresh.
- The Vitest sentence left core's tests wording for `.melian/lenses/tests/LENS.md`. No prober on this repository reads it there yet, since the tests lens does not probe; it is still where the repository's own test runner belongs.
- `.melian/lenses/trust-boundary-probes/LENS.md` gives a worked script that imports the checkout's source by absolute path.
- The tests and trust-boundary-probes lenses get new versions, and every probing run, the tests prober's included, is asked again once.
