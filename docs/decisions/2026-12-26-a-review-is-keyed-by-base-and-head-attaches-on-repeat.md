# STORAGE-4. A review is keyed by base and head, attaches on repeat, and a replaced review writes nothing

A review's key comes from `Revision.key(scope)`, never a string built by hand. An index names one lens task for each head, and one adjudication task for each head and input. A repeat call attaches to that work instead of starting again. Whether to reuse is decided by comparing request keys alone (but see [STORAGE-8](2026-12-26-request-keys-hold-melians-whole-install.md)).

A newer review of the same change can replace one still running. So every commit that writes a task's outcome first asks `stillOwns` whether the index still names its lens and verification tasks. If not, it writes nothing, and the review ends `superseded`. A replaced review starts no more probes. Finished lens tasks can still be attached to, as [LENS-30](2026-12-26-a-finished-lens-run-is-reused-when-its-request-is-unchanged.md) says.

The commit that replaces a triage decision also clears the revision's stored verdict. So a crash never leaves the old one to publish.

Why: A crash must not double what models cost, or let an older verdict overwrite a newer one.

Decided: identity and attachment not recorded; triage builder; `stillOwns` coordinator 2026-11-14, [PR #296](https://github.com/melian-agent/melian/pull/296), not a ruling

Serves: [promise 7, 9, 13](../promises.md).
