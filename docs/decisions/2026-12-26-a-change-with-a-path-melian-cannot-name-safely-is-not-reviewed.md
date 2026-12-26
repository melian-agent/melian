# TRUST-12. A change with a path Melian cannot name safely is not reviewed

Melian checks every changed path, on both sides. If one is not valid UTF-8, or holds a character that `visibleText` would escape, the review ends not reviewed, with exit code 2. It ends before any lens task is created, and stores no round or record. The reason names each file as git quotes its bytes. A changed path longer than 512 bytes, as JSON writes it, is refused too.

Why: Percent-encoded storage let `caf\xe9.ts` and `caf%E9.ts` share a key.

Decided: maintainer 2026-12-11 (cs), [issue #754](https://github.com/melian-agent/melian/issues/754), "refuse such names, and file a follow up"

Serves: [promise 4, 13](../promises.md).
