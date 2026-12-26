# STORAGE-15. One coordination mechanism per kind of collision

"Each kind of collision has one mechanism, and new code uses it."

- **Within a process,** Pi Durable's commit puts writes in order, and each proves that it still owns what it writes.
- **Across processes or hosts,** core's `Lease`. A lease is a claim that runs out. It holds the holder's identity and a number that rises each time the lease changes hands. "the fencing generation, not the expiry, is the safety".
- **Writes to an outside system** can be repeated without harm, and are checked against that system first.

One writer to a local store at a time is a stated limit. A lock across processes is milestone 3 work.

On the shared store only publication takes a lease ([STORAGE-16](2026-12-26-hosts-share-immutable-records-behind-a-store-port.md)). The static checks' worktrees and evidence removal are to take a local one ([issue #633](https://github.com/melian-agent/melian/issues/633)). A worktree's lock reason keeps the form `melian-static pid <pid>`, because older builds read it to tell a live run from a dead one.

Why: PRs [#294](https://github.com/melian-agent/melian/issues/294) and [#310](https://github.com/melian-agent/melian/issues/310) each invented their own coordination. A disagreement over the form of a lock deleted a live run's files.

Decided: maintainer on 2026-11-08, and 2026-10-21 (one writer to a store), taking the coordinator's recommendation.

State: partly built (`Lease` is in core and nothing uses it). The fence on merge-group statuses is no longer needed

Serves: [promise 9](../promises.md).
