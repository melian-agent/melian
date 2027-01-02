# The release window has a committed copy

Amends: [One quarantine policy](2026-10-06-tool-quarantine-source.md), which file the runtime reads

Status: chosen by the builder for [issue #952](https://github.com/melian-agent/melian/issues/952), and agreed by the coordinator.

Problem: Melian refuses an external tool released too recently. It read the number of days from the repository's `.npmrc`. A probe and a workspace hide every `.npmrc`, since one can hold a login. So Melian's own source could not open its tool cache there, and 282 of its tests failed for that alone.

Example: a reviewer runs `tool-cache.test.ts` in a probe to test a change to it. All 90 tests fail with `EACCES`, and the reviewer reports a defect that is not there.

Choice: Melian reads `packages/pipeline/release-policy.npmrc`, from its source as the published package already did. The file is committed, and no build copies it. `npm run check` fails unless it is `.npmrc`, byte for byte, so the two windows cannot part.

What it gives up: a change to the window edits two files. The gate says so when one is forgotten.

Against: letting a probe read `.npmrc`. It is hidden for what such a file can hold in any repository, not for what ours holds.
