# STORAGE-7. Code versions come from recorded module hashes, and a task runs only on its own build

A producer is a part of Melian that makes stored results, such as the checks or the verifier. `packages/pipeline/src/code-hashes.ts` records the SHA-256 of each module and the modules each producer uses. `npm run code-hashes` writes it, and `scripts/code-hashes.test.mjs` fails on a stale entry. Each request holds `codeVersion(producer)`.

Each task records `code` and `packages`. One whose values differ from this build's stops when it starts or resumes, asks no model and records nothing. An adjudication then fails. The others end aborted.

Why: Version numbers raised by hand were forgotten, or collided across parallel pull requests. A build could resume another's task.

Decided: maintainer 2026-11-16 (cs), [issue #437](https://github.com/melian-agent/melian/issues/437) ("Melian relies on hashes, not manual version bumps, wherever it can."), 2026-11-22 (abort with no model), 2026-11-29 ([PR #667](https://github.com/melian-agent/melian/pull/667), the unidentified-install gap, [STORAGE-8](2026-12-26-request-keys-hold-melians-whole-install.md)); layouts coordinator

Serves: [promise 7, 13](../promises.md).
