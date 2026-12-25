# [Pull request 678](https://github.com/melian-agent/melian/pull/678): fixes for the host round on 42dfebc09

The coordinator's host round on 42dfebc09, [comment 7264251931](https://github.com/melian-agent/melian/pull/678#issuecomment-7264251931), raised eight acknowledge findings. Seven are fixed here, each from a test that failed first. The coordinator took `af5f646adaffbbf2`, a redirect that keeps the registry's login, to the maintainer, and nothing is built for it.

## Fixes

- ac429621b, for `887f73bf79a2ba1e`: a pin whose lockfile `resolved` names an origin other than the registry in use, or npm's default registry, which npm swaps for the one in use, is refused as `notFromRegistry` before the registry is asked.
- 348dd2e28, for `1a7b09f1be3c6569`: a successful read's heading quotes the pinned name and version. Refusals already reached the lens inside the findings quote.
- ebe8f95d9, for `caa19e5e9030e20e`: a read is vouched only when the hash is strong and the registry is one the user's configuration picks too. Npm's loader is asked twice, with and without the head's `.npmrc`; when the answers differ, the heading says the head chose the registry.
- 9ec891a23, for `51c50c2102285b60`: `docs/design.md` names `npm-registry-fetch` where it still said pacote.
- b453d4b39, for `850a6d57ac19a5f4`: the sha1 test serves the same bytes from two registries, so both reads succeed and the second must ask its own registry. The old test survived dropping the registry from the store's ref; the new one fails.
- 455762bbc, for `0b90b0476fddadf3`: a test that fails with the guard removed, at 3 verifier conversations where 6 were due. The existing next-review test also failed without the guard, so the round's claim did not hold at this head.
- c9a8d0ae9, for `6df92310377edccb`: fetch and store scratch folders are named `.fetch-<pid>-` under `dependencies/scratch`, which `CacheScratch` now sweeps. It closes [issue #681](https://github.com/melian-agent/melian/issues/681).
- e59396768: tests for two survivors, the trim of the user's registry's trailing slashes and the guard on a `resolved` that is not a URL.

## Limits

- The dependency read memo does not key on `resolved`. Two lockfile entries with one name, version and hash but different `resolved` URLs can share a read. Telling them apart needs path addressing.
- A lockfile written against a mirror the user does not use reads as `notFromRegistry`. It fails closed.

## Mutants

`melian mutants list 42dfebc09...c9a8d0ae9 --json --all` lists 74 mutants, none omitted: 51 generated and 23 string literals ignored by configuration. All 51 ran by hand on two runners in two worktrees, each against one named test that passed unmutated.

- 49 were killed at c9a8d0ae9.
- 2 survived and are killed by e59396768's tests, run by hand there.

The one-line change to `cache-scratch.ts` yields no generated mutant. Removing the new sweep entry by hand fails the scratch test.

The rows are in `2026-11-29-pr-678-round-three-mutants.json`, and the runs in `-mutant-runs.json` beside this entry.
