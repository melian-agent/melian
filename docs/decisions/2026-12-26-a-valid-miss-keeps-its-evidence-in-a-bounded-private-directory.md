# EVAL-7. A valid miss keeps its evidence in a bounded, private directory, and its cause is worked out on read

A miss is a valid finding another reviewer made and Melian did not.

**The evidence.** When `adjudicate` judges an unmatched external finding `valid`, Melian writes once, under `evidence/<changeset>/<round>/`:

- the round's lens conversations that covered the file;
- the verifier conversations that overlap its lines;
- the base, head and policy commits, with the blob IDs of the lens files.

Each stage keeps at most 16 MiB. `evidence.budget`, 1 GiB by default, bounds the whole. Past it Melian keeps no new evidence, still records the judgement, and exits 1. Only `melian compare evidence` reads the directory. Pruning is [STORAGE-14](2026-12-26-melian-store-prune-removes-only-rebuildable-cache.md): "Melian's store is never deleted by hand".

**The cause** is never stored. `melian compare export` and `stats` work it out each time from the round's telemetry, diff and verdict. It is one of `not covered`, `cut short`, `never shown`, `seen, not reported`, `reported, refuted`, `reported, not matched` and `no record`. It is labelled as Melian's first read, as of that export. A clone without the round's commits or telemetry reads `no record`.

Why: Later rounds overwrite the telemetry that explains a miss. A stored label would freeze the rule that made it.

Decided: evidence builder 2026-11-20, [issue #559](https://github.com/melian-agent/melian/issues/559), its numbers coordinator (ratified); causes coordinator 2026-11-21, [issue #559](https://github.com/melian-agent/melian/issues/559) item 2

State: partly built (listing built; removal waits for [issue #633](https://github.com/melian-agent/melian/issues/633))

Serves: [promise 18](../promises.md).
