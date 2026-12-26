# STATIC-1. Melian uses Enola only through its documented interfaces, at a pinned release

Enola is a separate tool that reads a repository and builds a graph of its symbols and calls. Melian uses the files it documents, versioned by `format_version`, and its JSON queries on the command line. It never speaks MCP to Enola, rebuilds its algorithms or runs its upgrade command, and keeps no fork. Enola runs as a process of its own. Its graph cache lives under Melian's state directory, never on the state branch.

The pin is v0.4.40 in `tools.yaml`, for Darwin and Linux, amd64 and arm64. Each is pinned by its release asset's digest, with no exception to the release-age rule ([TOOLING-8](2026-12-26-melians-own-tools-yaml-pins-every-external-tool.md) checks it).

Why: A graph worked out in advance beat a search that timed out.

Decided: not recorded, restated by step 26's audit, [issue #238](https://github.com/melian-agent/melian/issues/238); the pin builder, [issue #346](https://github.com/melian-agent/melian/issues/346)

Serves: [promise 15, 19](../promises.md).
