# Issue 940: on a Mac, the next workspace clears what a dead run left

For [issue #940](https://github.com/melian-agent/melian/issues/940). [The decision](../decisions/2026-12-31-the-next-workspace-clears-a-dead-runs-machine-on-a-mac.md) holds the rules and why.

- **Before:** Melian was killed while `npm ci` ran in a machine on a Mac. The machine ran on, with the Mac in reach, until a person deleted it.
- **After:** the next workspace to open deletes the machine, then its network, then the run's folder.
- **Reused:** the sweep, `Owner` and the label `melian.owner`, all from [issue #880](https://github.com/melian-agent/melian/issues/880). The sweep's code did not change.
- **Gone:** the network's own form of owner label, which nothing read, and a second copy of how the adapter lists networks.

## Runs

The tests came first. Against the stand-in tool, the next open deleted nothing. On a real Mac, with `main`'s adapter, the dead run's machine was still listed, in prepare and after it. With the change, all 20 tests of `container-workspace-real.test.ts` pass on `container` 1.8.0 under macOS 27.3.1. They left no machine, network or image behind.

## Mutants

[The inventory](2026-12-31-issue-940-a-dead-runs-machine-on-a-mac-mutants.json) covers `34e69d461...1f976d53c`: 82 mutants to prove, 69 killed by this change's tests and 13 by tests that were there before, none equivalent. Each ran by hand, alone against its named test, which passes unmutated. A first run killed 79. The other three, two seeded defaults and a `some` turned to `every`, got assertions and died in a second run.

`docker-workspace.ts` changed by one line, which reads the label's name from the sweep. The enumerator finds nothing to mutate there, so the inventory claims nothing for it. The tests in `docker-workspace.test.ts` that name the label hold it.
