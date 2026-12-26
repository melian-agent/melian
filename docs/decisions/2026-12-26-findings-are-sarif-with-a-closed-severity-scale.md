# FINDING-1. Findings are SARIF with a closed severity scale

SARIF is a standard file format for code findings. Melian uses it with extensions of its own. Each finding has a stable ID and a cause: `introduced`, `affected` or `pre-existing`. Severity is a fixed list: `P0` to `P3`, plus `nit`.

Why: Tools and GitHub read SARIF. A closed list keeps resolution deterministic.

Serves: [promise 2, 14, 19](../promises.md).
