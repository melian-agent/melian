# TOOLING-19. A lint rule keeps policy reads on object IDs

`biome/object-by-path.grit` reports a `<revision>:<path>` string or template inside a function that also contains `"show"` or `"cat-file"`, in every file under `packages/*/src/`. It points to `packages/core/src/source.ts`, which reads policy, standards and lenses only by object ID. One exclusion, `guardrails.ts` (`blobText`), stands until [issue #591](https://github.com/melian-agent/melian/issues/591). A test requires exactly that one read.

Why: `git show <rev>:<path>` lets git resolve the name, and the CLI once read `melian.yaml` that way.

Decided: maintainer 2026-11-18, relayed by the coordinator 2026-11-20, [issue #539](https://github.com/melian-agent/melian/issues/539); the exclusion coordinator

Serves: [promise 15](../promises.md).
