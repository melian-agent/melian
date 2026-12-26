# STORAGE-5. Every result key is `KeyedRequest.of`, with four exclusions

A key decides whether two results are the same work. Core's `KeyedRequest.of(producer, request, unkeyed)` builds every one. It is the SHA-256 of canonical `{ producer, request }`. Only four fields may be left out: `nonce`, `language`, `bestEffort` and `chosenBy`. They are written only in core's `requestExclusions`. No request holds an absolute path or an ID that storage made. If an input cannot be read or identified, nothing reuses the result. An input on neither list goes to the coordinator before a fix.

**A check run** is keyed by base, head and tier, and by a request that holds:

- its configuration, less the keys that only change display;
- the source of its policy, and for a working tree the text of each `melian.yaml`;
- Melian's tool pins, the analysers' versions and the digests of the install;
- Melian's own check code and install ([STORAGE-7](2026-12-26-code-versions-come-from-recorded-module-hashes.md), [STORAGE-8](2026-12-26-request-keys-hold-melians-whole-install.md));
- facts about the host: platform, architecture, Node, and whether the filesystem ignores letter case.

With mutation on it also holds Stryker's version and install, whether the head is trusted, the cold flag, and `LANG` or null. The runner passes `LANG` to every tool. `PATH`, `HOME` and `TMPDIR` stay out. No host attaches its own mutation run to another host's record.

Why: Narrower comparisons written by hand kept missing inputs ([PR #436](https://github.com/melian-agent/melian/pull/436)). A test that reads the locale can kill a mutant under one `LANG` only.

Decided: maintainer 2026-11-14 (triage keyed by request; enclosing functions join) and 2026-11-15 ("agree on all": the two limits of the `LANG` gap; issues [#458](https://github.com/melian-agent/melian/issues/458) and [#459](https://github.com/melian-agent/melian/issues/459)), both (cs); keying `LANG` coordinator 2026-11-15

Serves: [promise 7, 13](../promises.md).
