# STORAGE-17. The git record store: refusal by location and fixed bounds

The git store keeps records on a branch, `melian/state`. The tip is that branch's newest commit.

**An unknown file.** Melian knows an entry only as a mode-100644 file, at `changesets/<changeset>/cell.json` or at the path its own bytes give. An unknown entry under `changesets/<A>/` refuses calls about A alone. Any other refuses every call. The error is `RecordError` `unknownFile`, and `melian doctor` names it.

**Pushing.** A push names the tip it fetched (`--force-with-lease`). If another host got there first, Melian fetches and decides again until the deadline. A push stopped part-way counts as landed when its commit is in the tip's history, so each call fetches the whole history. A write that would pass a limit pushes nothing.

**Bounds.** `tipLimit` 256 MiB, `entryLimit` 65,536, a listing of 64 MiB, one two-minute deadline a call, and twenty retries for deleting a ref and updating a hint.

Why: Refusing the whole branch let one bad file halt every review. A remote that flooded standard error filled memory.

Decided: maintainer on 2026-11-14 (cs), [issue #393](https://github.com/melian-agent/melian/issues/393) ("4. A"), and 2026-11-15 (whole-history fetch); `stderrLimit` is the builder's, [issue #469](https://github.com/melian-agent/melian/issues/469), not a ruling.

Serves: [promise 8, 13](../promises.md).
