# EVAL-10. Golden expectations measure parity with the review of record, not one lens

A golden is a stored example change with the findings a reviewer should make. Its expectation names a `source` lens only when that lens alone should find the defect. A golden is never loosened to lift a lens's score.

Why: The first live measurement of probing scored a right finding by `correctness` as a false positive, on the golden `trust-boundary-probe-claim-lost-release`.

Decided: maintainer 2026-11-16 (cs): "Parity is about the review of record, irregardless which lens came by it, that's the whole point"; wording builder

Serves: [promise 18](../promises.md).
