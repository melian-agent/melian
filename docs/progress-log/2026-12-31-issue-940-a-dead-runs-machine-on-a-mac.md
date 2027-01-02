# Issue 940: on a Mac, the next workspace clears what a dead run left

For [issue #940](https://github.com/melian-agent/melian/issues/940). [The decision](../decisions/2026-12-31-the-next-workspace-clears-a-dead-runs-machine-on-a-mac.md) holds the rules and why.

- **Before:** Melian was killed while `npm ci` ran in a machine on a Mac. The machine ran on, with the Mac in reach, until a person deleted it.
- **After:** the next workspace to open deletes the machine, then its network, then the run's folder.
- **Reused:** the sweep, `Owner` and the label `melian.owner`, all from [issue #880](https://github.com/melian-agent/melian/issues/880).
- **Gone:** the network's own form of owner label, which nothing read, and a second copy of how the adapter lists networks.

## What the first reviews found

All three reviews of `154f57c2d` found one defect. A machine from an earlier build has no label, so the sweep did not see it, and removed the folder it was writing. The review of record also found a machine still being made that lost its folder. One rule answers both, in `4d51c431c`: a folder goes only when a listing read last holds nothing of its run's. It sits in the shared sweep, so Docker gains it, and the adapter's own check after a failed delete went away.

The reviews also asked for a test of each call's 30 seconds. The unit tests read the limit each call is given. Four more stall a real process in turn, and the sweep ends.

## What the next round found

The round on `fc3226e9e` found one cause in three places: a thing Melian could not tie to an owner passed for harmless. A label that named no owner hid the machine's mount, an earlier build's network read as nobody's, and a mount above or below a copy read as no mount. `1b8f2b3de` answers all three. A machine is known by its mount alone and carries no label, and an owner that does not parse keeps every folder. The source did not grow.

## What the third round found

The round on `a72d4e98f` found that a machine without a name of Melian's was not looked at, so a folder it mounts could go. `8321c4134` keeps the folder and never ends such a machine. It also takes away an option that only tests used, to set the limit on a call. A machine still being made for a command stays a limit, which the decision states.

## Homebrew's copy of the tool

Melian looked for the tool only where Apple's installer puts it, so a Mac with Homebrew's copy opened no workspace. The maintainer ruled "Trust Homebrew" on 1 January 2027, in the coordinator's session. `0b9c3f482` adds that place, second. Before it, the real tests skipped on such a Mac unless they were handed the path. Now they find the tool as Melian does, and all 20 pass. The enumerator finds nothing to prove in that commit: its change is two strings in a list, which one test holds word for word and failed without.

## What the fourth round found

The round on `753c35dde` found one class in four forms: Melian read who can write a folder from the spelling of a path. A folder above, a link, and a folder renamed to `.trash` each hid a run. `9bf16b18a` compares real paths instead, in the sweep, where the folders go. Any listed machine keeps every folder it can write, and a path that cannot be resolved keeps them all. It also stops a call that ignores the first signal. An earlier build's round had found that, and no comment had shown it.

## Runs

Each test came first. Against the stand-in tool, the next open deleted nothing. On a real Mac, with `main`'s adapter, the dead run's machine was still listed, in prepare and after it. For the reviews, 19 tests failed at `154f57c2d`, and on the real Mac a machine with no label ran on. For the next round, 20 failed at `fc3226e9e`. The test that the last listing can fail alone passed there, since that code was right; it fails on `154f57c2d`, which listed once.

With the change, all 20 tests of `container-workspace-real.test.ts` pass on `container` 1.8.0 under macOS 27.3.1. They left no machine, network or image behind. A script then killed Melian as the tool's client started, and swept at once. At `154f57c2d` the folder went under a running machine in 8 of 8 tries during prepare. With the change it did in none of 8 during prepare, and none of 8 after it.

## Mutants

[The inventory](2026-12-31-issue-940-a-dead-runs-machine-on-a-mac-mutants.json) covers `7075f5f0d...fd64f3259`: 158 mutants to prove, 102 killed by this change's tests, 54 by tests that were there before, and 2 equivalent. Each kill ran by hand, alone against its named test, which passes unmutated. `container-workspace.ts` now names a signal, which ends only the one process a call started. So no mutant ran against a test that reaches the time limit. The signal's own proof is that test, which failed four times of four without it.

`docker-workspace.ts` changed by one line, which reads the label's name from the sweep. The enumerator finds nothing to mutate there, so the inventory claims nothing for it. The tests in `docker-workspace.test.ts` that name the label hold it.
