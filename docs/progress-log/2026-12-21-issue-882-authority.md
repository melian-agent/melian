# The convenience check asks sandbox-runtime

[Pull request #884](https://github.com/melian-agent/melian/pull/884), for [issue #882](https://github.com/melian-agent/melian/issues/882). The fifth pass, after [the fourth](2026-12-21-issue-882-final-round.md).

## Why

On the head the fourth pass pushed, [2595e2509](https://github.com/melian-agent/melian/commit/2595e25097f8629ae68563d4bef5c81203366159), the Actions round, [run 50730578216](https://github.com/melian-agent/melian/actions/runs/50730578216), and the waived own-build round each raised a P2 of one class: the refusal hand-built the paths sandbox-runtime makes writable. One finding was that it refused a read under another home of the user's, where sandbox-runtime makes nothing writable. The other was that it used the home directory found when the workspace opened, while sandbox-runtime finds it again at the wrap. Earlier passes had met a second home's spelling and a link. On 2026-12-21 the coordinator chose, as an approach and not a ruling, to ask the authority in this pull request.

## The change

- `probe.ts` exports `readRules`, the read rules the wrap gives sandbox-runtime, which the wrap now uses itself. It also exports `convenienceWrites`, the directories `getDefaultWritePaths` names beyond those a read denial of `/` leaves.
- `start()` denies reading each convenience directory under each spelling, taking the list from `convenienceWrites()`.
- Just before the wrap, the command asks `convenienceWrites` of its own read rules. If any directory is named, it starts nothing and says which.
- The refusal in `openedDirectories`, and `sandboxWorkspaceSettings.convenience`, are gone. A read below a convenience directory, or of where a link there leads, now runs, since sandbox-runtime makes nothing writable for it.

## Tests first

Two tests failed on the fourth pass's head for the reported reasons, then passed:

- The home directory changed between the open and the start: `expected [ 'open', 'wrap' ] to not include 'wrap'`.
- A read of `.npm/_logs` under another home of the user's: `expected 'the workspace reads /tmp/melian-sandb…' to be undefined`.

The six `openedDirectories` tests of the refusal became start-level tests. One reads the directory itself and starts nothing. One reads above, beside and below it, and starts. Two read through a link at `_logs` and a link at `.npm`; each starts, and denies reading both the literal path and the target, as the full round on the third pass's head asked when it found no start-level test of a linked `_logs` (finding 40fdedd871988d9c). `sandbox-workspace.test.ts` passes 209 tests.

## The authority's answer is the wrap's

The rule rests on `getDefaultWritePaths` naming what the wrap makes writable. A new test in `sandbox-workspace-real.test.ts` checks this on the real sandbox, through `RuntimeSandbox`. It reads the directory above `~/.npm/_logs`, the directory itself, and one under it. For each, it asserts what `convenienceWrites` names, then runs a write into the directory and checks the host. Run as `nobody`, the host is written only when the directory itself is read, which is the only case the authority names. The file passes all 27 tests.

## Mutation proof

The 23 mutants of the changed lines in `probe.ts` and `sandbox-workspace.ts` were each run alone against a named test that passed unmutated first. Twenty-one are killed. Two are equivalent. The error's code is rewrapped by the command's exit handler, which reads every setup failure as `unavailable`. The separator between named directories never shows, since `~/.claude` is a path no workspace may read. The inventory is beside this entry.
