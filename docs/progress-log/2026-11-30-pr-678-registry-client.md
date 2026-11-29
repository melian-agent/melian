# [Pull request 678](https://github.com/melian-agent/melian/pull/678): the registry client and the head's configuration

The maintainer ruled on 2026-11-30, on [the pull request](https://github.com/melian-agent/melian/pull/678#issuecomment-7263125242), and confirmed the coordinator's reading of the configuration ruling the same day, in the coordinator's session.

## Changes

- 072b48a15: the npm adapter fetches through `npm-registry-fetch` 20.0.2 in place of pacote. It reads the version's abbreviated packument, takes `dist.tarball`, and refuses a tarball on another origin than the registry's. Each answer is read up to 32 MiB. The lockfile drops 26 packages, 538 entries to 512, `node-gyp`, `@npmcli/run-script`, `sigstore` and pacote among them. The test that refuses an off-host tarball failed first: pacote fetched it.
- 41ff21eee: core's `TreeConfiguration` names two modes. A head the reviewer vouches for with `--trust-head` gets its `.npmrc` as written; every other head is sanitised, and a sanitised line that reads an environment variable is dropped. That closes round finding 1661ed7d for every head but one the reviewer vouches for. Its test of the sanitised variable line failed first with the check removed: the registry received `Bearer secret`.
- 813a5988d: tests for the packument's tarball type check and the trim of a registry's trailing slashes, which two mutants survived. The `URL.canParse` guard went: a string `URL` cannot parse throws, and reads as a registry error too.

## Mutants

`melian mutants list d85e5334c...813a5988d --json --all` lists 64 mutants, none omitted: 46 generated and 18 ignored by configuration. All 46 ran at 813a5988d, the final head, since 813a5988d shifted the lines an earlier run had matched.

- 43 are killed. Each ran against one named test that passed unmutated, with exactly one test collected, and failed with the mutant.
- 3 are equivalent: the optional chains on the packument's `versions`, version and `dist`. Without them a missing field throws a `TypeError`, which the fetch reads as the same `registryError` the type check gives.

The rows are in `2026-11-30-pr-678-registry-client-mutants.json`, and the runs in `-mutant-runs.json` beside this entry.
