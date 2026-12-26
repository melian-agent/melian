# TRUST-20. Probes may run up to eight pinned tools the base names

The root `melian.yaml` may name at most 8 tools under `probe.tools`. Each must be pinned in Melian's own manifest, or the name is a configuration error. `node`, `npm`, `npx`, `corepack` and `git` are refused. Nested files and `melian.local.yaml` refuse any `probe` key. The tools are read from the base's policy alone. The probing key holds each tool's name and digest, sorted.

A probe never reads Melian's tool cache. It gets its own read-only copy, checked against the hash taken when the download matched its pin. A copy that fails the check opens no probe, and ends probing at that level. A tool that cannot be fetched leaves the level without probes, or fails it under `--require-probes`.

Why: Probers skipped attacks that needed Enola. An attacking review on [#690](https://github.com/melian-agent/melian/issues/690) showed that the cache could be swapped between the hash and the read.

Decided: maintainer 2026-12-06 (cs), [issue #690](https://github.com/melian-agent/melian/issues/690), "690 tools yes"; base-only and name-check placement the coordinator's

Serves: [promise 15, 17, 18, 19](../promises.md).
