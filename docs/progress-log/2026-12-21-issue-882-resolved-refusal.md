# The convenience refusal compares resolved against resolved

[Pull request #884](https://github.com/melian-agent/melian/pull/884), for [issue #882](https://github.com/melian-agent/melian/issues/882). This is the third pass, after [the second pass](2026-12-21-issue-882-read-denial.md#the-second-pass).

## The attack on the refusal

The second pass made the refusal check every spelling of the home directory Melian knows. Its fix-range round found the gap, not the attack on the rule that ran before the pass. That attack tested sandbox-runtime's behaviour, not Melian's refusal. So a fresh agent attacked the refusal at 8adf87c79 with 15 cases, as unit tests of `openedDirectories`.

Twelve passed. The refusal fired on reads of `~/.npm/_logs` and below it, reached:

- through a linked home, and its real path;
- through `otherHomes`, and a linked one;
- through a home alias not in `otherHomes`;
- through a link from outside the home into `_logs`;
- through `..`, `.`, `//` and a trailing slash.

`~/.claude/debug` is refused by the rule for `~/.claude`. A dangling link is refused as missing. `_logs` as a file is refused. `~/.npm`, `~/.npm/cache` and `~/.npm/_logs2` still open. Run as `nobody`, `sandbox-workspace-real.test.ts` passed all 24 tests.

Three failed:

- 9a: `~/.npm/_logs` links to another directory, and the workspace reads that directory. It opened.
- 9b: `~/.npm` links to another directory, and the workspace reads `~/.npm/_logs`, or the same directory by its resolved spelling. It opened.
- 9d: `_logs` is bind-mounted elsewhere, and the workspace reads the mount point. It opened. Only root on the host can make the mount, so the decision names it as a limit.

The missed home spelling was the first instance of one class, and 9a and 9b are the second; the coordinator agreed on 2026-12-21. The read is resolved through its links, while the candidates resolved only the home. The rule that closes the class compares resolved against resolved.

## End to end first

Before the fix, the coordinator asked whether 9a and 9b were holes on the real sandbox. A case runner on sandbox-runtime 0.0.81, run as `nobody`, wrapped a command that wrote through every spelling, with the read the refusal let through. It ran twice: once with Melian's read denials, which name the resolved spelling, and once with the literal spellings alone.

- Control, a read exactly at `~/.npm/_logs`: the command wrote a file into the host's directory, in both runs.
- 9a and 9b: the writes through the link went to the command's scratch, and the writes to the resolved directory were refused. The host was unchanged, in both runs.

So the refusal closes no hole. It keeps the rule true, whatever sandbox-runtime does with a link.

## The change

`openedDirectories` adds each convenience directory's resolved spelling, `real(join(home, each))`, to the candidates for every home. The decision says that the refusal compares resolved against resolved, and gives the end-to-end result. It names what resolving cannot see: a bind mount, and a link made after the check. It splits a sentence of 52 words.

## Tests first

Two tests from 9a and 9b failed on 8adf87c79 with `expected { Object (opened) } to deeply equal { Object (refused) }`, then passed with the fix. `sandbox-workspace.test.ts` passed 208 tests.

## The fix-range round on this pass

The own-build round on 8adf87c79...03a60102b ran for 11 minutes and cost $4.94. It raised one acknowledge finding: the resolved candidate was tested only under the main home. A new test puts a linked `_logs` under an `otherHomes` entry and reads its target. It passes, and fails with the round's mutant, `real(join(host.home, each))`, applied by hand. The round's six advisories were sentences past 25 words and a bare issue number, all fixed, and a limit added to this pull request's own unmerged decision, which stays.

## Mutation proof

The 12 mutants of the refusal's lines were each run alone against a named test that passed unmutated first. Eleven are killed. One, the seeded default of `otherHomes`, is equivalent: it yields relative paths, and a resolved read is absolute. Stryker has no mutant that drops one array element, so the new candidate is proved by the two new tests, which fail without it. The inventory is beside this entry.

## The fix-range round on the second pass

The own-build round on 1c9dbb2cc...8adf87c79 ran for 10 minutes and cost $4.05. It raised three P3 advisories. Two say this pull request edited existing log entries, but both are its own unmerged entries. This pass adds new files instead. The third named the 52-word sentence, which is now split.
