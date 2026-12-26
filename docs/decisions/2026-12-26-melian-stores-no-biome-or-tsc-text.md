# STATIC-6. Melian stores no Biome or tsc text

A Biome or tsc finding keeps only its rule code, file, line, column and severity. Its message, its explanation and the text that tells it apart are one fixed sentence that names the tool and the rule. Core's `staticFindings` writes it.

No stored or rendered surface carries Biome's or tsc's text. That covers verdict JSON, `melian findings`, publications, and what a lens or verifier is given. Enola's and Stryker's is still kept in the host's store, and is not shared ([STORAGE-21](2026-12-26-a-static-checks-findings-count-and-are-shared.md)).

A failed run keeps its exit code and a fixed sentence. A dismissal's reason is still published. A result with no readable line is identified by its line and column.

Why: A head's `biome.json` that extended `/proc/<pid>/environ` had Biome quote the file into a stored error ([PR #275](https://github.com/melian-agent/melian/pull/275)). Filtering by hand found eight routes past the filter.

Decided: maintainer 2026-11-07, [PR #282](https://github.com/melian-agent/melian/pull/282), "store no tool text"; he accepted that older copies stay until a fresh review, and that counts and places can leak one bit a round

Serves: [promise 17](../promises.md).
