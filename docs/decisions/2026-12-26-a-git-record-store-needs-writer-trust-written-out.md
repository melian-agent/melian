# TRUST-25. A git record store needs writer trust written out

A `git:` record store holds records that hosts share. Melian counts them only when the base's root `melian.yaml` writes `trust.writers: true`. If the setting is absent or `false`, Melian refuses the store before reading it. The default, `true`, still governs everything else.

Why: Counting a record lets a lens skip a file, so the repository opts in.

Decided: maintainer 2026-12-15 (cs), strict reading

Serves: [promise 8, 15](../promises.md).
