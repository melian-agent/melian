# Deny reading the directories sandbox-runtime would make writable

[Pull request #884](https://github.com/melian-agent/melian/pull/884), for [issue #882](https://github.com/melian-agent/melian/issues/882). The race is the one [pull request #802](https://github.com/melian-agent/melian/pull/802) left as a named limit: sandbox-runtime makes `~/.npm/_logs` and `~/.claude/debug` writable if they exist when it wraps a command, and Melian denied only those that existed when it built the policy.

## The first approach, reviewed and replaced

a63a9043b looked again after each wrap and wrapped again with a denial for any directory that had appeared. All three reviews on 2536a22ce found it unsound:

- Codex's adversarial review, the Actions round's design lens (226dee0814254e33) and the own-build round (5ab30f4ea1f04274, 6d28dc05ae52aa35): a directory present during the wrap, removed before Melian looked, and made again before the command started kept its writable bind.
- The review of record (R1, with a probe on the real sandbox) and the Actions round (727d89ab7e239ee7, 0a40c3d783ab02b7, c5194d334823a06a): sandbox-runtime 0.0.81 counts each wrap, and deletes no mount point while the count is above zero, so two wraps and one cleanup left mount points on the host.
- The own-build round's tests lens: no test covered a second pass of the loop.

The coordinator chose the issue's second fix on 2026-12-21, with a short review of the rule first.

## The rule's review

A fresh Opus agent tested the rule against the real sandbox-runtime 0.0.81 and bubblewrap, case by case. It opened `~/.npm` and tried the logs directory in eight states. It was absent throughout, absent at the wrap and made before the start, present, or present and then removed and made again. It was a regular file, a link elsewhere, or a link whose target appeared later. Or `~/.npm` itself appeared later. In each, nothing reached the host's directory, and nothing was left on the host. The same held for `~/.claude/debug`, and under each spelling of a home reached through a link. One case failed: an allowed read exactly at `~/.npm/_logs` reopens sandbox-runtime's write, and the command wrote a file into the host's directory. So Melian now refuses such a workspace. It also found that a directory absent at the wrap and made before the start is readable, though not writable; the decision names that.

## The change

`SandboxAdapter.start` adds both directories, under each spelling of the home directory, to the policy's read denials whether or not they exist, and wraps once. `openedDirectories` refuses a workspace that opens either directory or a directory under one, under the home directory's given or real spelling. The decision is rewritten as closed by a read denial, with the two rules of sandbox-runtime it rests on and what remains.

## Tests first

Two tests from the reported defects failed on 2536a22ce, then passed:

- A directory made and removed again during the wrap: `expected [ …(63) ] to include '/tmp/melian-sandbox-unit-qGTXbA/home/…'`, since the command's policy denied it neither way.
- A command wrapped twice: `expected 1 to be 2`, one cleanup for two wraps.

The refusal's test fails with the refusal removed, which the mutants below show.

## Mutation proof

`packages/pipeline/src/sandbox-workspace.ts` guards trust. Its 22 mutants on the lines changed against `main`, the new ones and those on lines this change only reformatted, were each run alone against a named test that passed unmutated first. All 22 are killed. The inventory is beside this entry.

## The second pass

The own-build round on the fix range 2536a22ce...1c9dbb2cc raised six acknowledge findings, and CI failed on 1c9dbb2cc.

- CI's `check (26)` and `check (macos, 26)` failed in `sandbox-workspace-real.test.ts`, which skips as root, so the container's gate never ran it. Run as `nobody`, it failed the same way: the test still expected the first approach's refusal, `expected 'written\n' to be 'refused\n'`, where the write now lands in the tmpfs the denial mounts, and an opened `~/.npm/_logs` now throws the refusal. The test now asserts that nothing reaches the host's `~/.npm`, whether `_logs` is there at the start or not, and that a workspace reading `~/.npm/_logs` is refused. Run as `nobody`, all 24 tests pass.
- The refusal checked the home directory's given and real spellings, and missed one that reaches it through another spelling Melian knows (e17606742, a6dd41c4). The test, a folded spelling in `otherHomes`, failed first, `expected { Object (opened) } to deeply equal { Object (refused) }`, and passes now that the refusal checks every home Melian knows.
- The decision said more than the probes showed about logs absent at the wrap (6245282d). It now speaks of logs that exist when the command is wrapped.

The 12 mutants of the refusal's new lines were each run alone against a named test that passed unmutated first. Eleven are killed. One, the seeded default of `otherHomes`, is equivalent: it joins a relative path, and a resolved path is absolute. The inventory replaces the rows of those lines.
