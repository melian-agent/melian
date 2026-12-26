# TRUST-5. A marker is proved by a secret or a record

A marker is hidden text in a comment that says Melian posted it. Today it carries an HMAC-SHA256 signature made with a secret kept for each changeset: "author is a filter, never the proof".

Under the shared record, the publisher first records two things: the hash of a fresh value, and the login that will post. A marker counts when the records hold that hash under the post's key. The value is public once posted. So after a crash, a publisher takes a comment as its own only when the provider also reports its author as the recorded login. It never asks the token who it is. A token's first post records no login. [PUBLISH-6](2026-12-26-threads-the-open-set-comes-from-recorded-posts.md) says what a signature proves when Melian does not know its own login.

Why: Recovery must not depend on the token knowing who it is. A copied public value must not pass for Melian.

Decided: not recorded; the record form is rule 10 of the shared-record decision ([STORAGE-16](2026-12-26-hosts-share-immutable-records-behind-a-store-port.md))

State: partly built. The signature is built, in `packages/github`. Core has the `marker` kind of record, and nothing uses it yet.

Serves: [promise 9](../promises.md).
