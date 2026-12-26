# TRUST-22. A lens reads a dependency the head pins, running no code, against a strong hash

`read_file`, `search` and `list_files` take `dependency: {name, ecosystem?, version?}`. They read the package that the head's lockfile pins, at the head only, and quote it as untrusted text. Core's `DependencySource` port supplies it. This works for any head, since no code runs.

- **The hash.** A pin with no sha256, sha384 or sha512 hash is refused (`noStrongHash`), before Melian reads any configuration or registry. Melian checks the hash itself.
- **The download.** Only registry tarballs are fetched, with `ignoreScripts`. A tarball on another origin than its registry is refused. Any unsafe archive entry is refused. Melian does not depend on pacote, npm's own fetcher, which would bring code that builds and runs a package's scripts into Melian's install. The result is stored in `dependencies/npm.git` by name, version and hash.
- **Configuration.** The user's npm configuration applies. A head's `.npmrc` applies as written only under `--trust-head`. Otherwise it is filtered: only https registry lines and literal logins apply, and a line with a variable reference is dropped. A writer's head without `--trust-head` is filtered too.
- **The key.** No registry enters a key, but the way the head's `.npmrc` applied does. It is fixed when the task is created. A stored task that names none counts as filtered.

Why: [PR #619](https://github.com/melian-agent/melian/pull/619)'s defect, the form pi-ai gives a refusal, was found only by reviewers who opened pi-ai's source.

Decided: maintainer 2026-11-29 ("no executable code"), 2026-11-30 (no pacote, among others) and 2026-12-05 ([PR #678](https://github.com/melian-agent/melian/pull/678)); bounds (16 dependencies a conversation, 32 MiB an archive, 120 s, 10,000 files, 2 GiB store and others) builder (ratified)

Serves: [promise 17, 18](../promises.md).
