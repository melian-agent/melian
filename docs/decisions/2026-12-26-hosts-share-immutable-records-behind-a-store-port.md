# STORAGE-16. Hosts share immutable records behind a store port

Pi's working state stays on its host. Hosts share records instead, one fact each, never changed once written. They go through core's `RecordStore` port (add, list, readCell, writeCell, dispose, close). There are adapters for git, memory and a directory, and one suite of tests holds all three. A record's ID is the SHA-256 of its RFC 8785 canonical bytes. `list` and `readCell` return fresh data or fail. `writeCell` writes only if the value is what the caller last read.

**Which rounds decide.** "Nothing a verdict reads is chosen by a hash": a round names every record it read, and what stands is computed. A round stands unless a round that counts replaces it. No round replaces another yet: every round's `replaces` list is empty until [issue #395](https://github.com/melian-agent/melian/issues/395) decides who may replace what, and `ReviewRecords.round` keeps the parameter. The gate, the planned check that decides a merge, takes the worst standing round, and not reviewed is worse than blocking. Only a dismissal, post, status, ledger comment or comparison may supersede another, and only one of its own changeset, kind and key.

**Who is trusted.** Write access to the store is the trust ([TRUST-25](2026-12-26-a-git-record-store-needs-writer-trust-written-out.md)), and nothing in it needs sealing. With `trust.writers: false`, only records the trusted host signed count, and the store must be one only that host can write. A job that runs head code relays only review records, under its own run, with no `supersedes`; for a fork's head, only check results. A repository with no pinned key passes no fork's pull request.

An Actions round relays one batch, which holds exactly one round, when it closes ([PUBLISH-16](2026-12-26-an-actions-round-relays-its-records-once-at-close.md)). Closing a pull request disposes of nothing.

Why: The state branch mixed working state and record in one log that could not be merged, up to 1.1 GB against 56 MB of record. A round naming rounds its writer never read could later hide another host's block.

Decided: maintainer 2026-11-13 (cs), "lets adopt 377": no reliance on one provider's features, a contract that does not assume git, no key-distribution logistics, and a dismissal counts only from a writer; same-day sub-rulings on `trust.writers: false`, the fork key, computed inheritance, acknowledge failing the gate (now by the setting in [FINDING-3](2026-12-26-an-unresolved-acknowledgement-fails-melian-review.md)), and the override; that a round replaces none 2026-11-16 (cs), [issue #425](https://github.com/melian-agent/melian/issues/425) ("agree", option D)

State: partly built; `melian gate`, host-key signing, the publication lease and comment commands decided, not built

Serves: [promise 8, 20](../promises.md).
