# Issue 893: a probe request with bad files no longer counts as a refused probe

[Issue #893](https://github.com/melian-agent/melian/issues/893).

`run_probe` recorded an attempt, then let `openHeadProbe` check the probe's files. So a call the tool rejected for its arguments, such as a file named `probe.mjs`, the name Melian gives the script, left an attempt with no probe. Under `--require-probes` that read as a probe the sandbox refused, and the round read not reviewed. The prober had corrected its call and gone on. `run_probe` now checks the script and files with `validFiles`, the same check the open applies, before it records an attempt. An argument error is a plain tool error, and nothing is counted. A sandbox that will not open, run, stop or clean up still counts as before.

Both tests the issue names are in `packages/pipeline/test/probing-level.test.ts`, and each failed first on `origin/main`. A prober whose first call collides and whose second runs leaves a level that passes; it read `failed` before the fix. A prober whose first call collides and whose second meets a sandbox that will not start fails the level for one probe, not two; it counted two before the fix.

## Can a head use an argument error to avoid a probe

A head cannot choose a probe's arguments: the prober writes them, and the head's text reaches it only quoted as untrusted data. A head that still steers the prober into rejected calls gains nothing a probe could have shown:

- each rejected call is one of the lens's tool calls, so it spends the budget the policy sets, as any read does;
- an attack the prober leaves with no probe and no skip ends the lens, so the review reads not reviewed, unless the prober's own budget stopped it;
- an attack its budget stopped is named as unreached in the record and the round's comment, which [the budget decision](../decisions/2026-11-29-a-budget-end-counts-with-a-note.md) accepts.

A scratch run confirmed the second point: a prober that planned one attack and answered nothing left its level `ended`.

## Mutants

`melian mutants list origin/main...HEAD --claims-in packages/pipeline/src/lens-tools.ts --json --all` lists one generated mutant, in `lens-tools.ts`: the `validFiles` call's argument emptied to `{}`. `probe.ts` changed only by exporting `validFiles`, and holds none. [The inventory](2026-12-21-issue-893-probe-arguments-mutants.json) records it killed by the first test. Two hand mutants fail both tests: deleting the call, and moving it after the attempt is committed. Each test passed unmutated first.
