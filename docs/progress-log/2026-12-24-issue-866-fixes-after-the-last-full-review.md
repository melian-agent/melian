# The owed-only review's fixes after its last full review

The `melian round` workflow's [run 51675652740](https://github.com/melian-agent/melian/actions/runs/51675652740) and the build of [pull request #874](https://github.com/melian-agent/melian/pull/874)'s branch each read `findings, blocking` at 68670392a. The block was the policy notice on `scripts/macos-tests.json`, which the maintainer read on 2026-12-24, "874 test list read". Both rounds found remotes that passed the parser fix while git connected elsewhere: a colon in an scp form's user info, percent-encoding, and brackets. It was the second round running to find a new spelling of one class, so the builder raised the class, and the coordinator chose an allow-list on 2026-12-24, as its own decision.

- df803834c and 48c3da334: a remote's user info is a plain token, a user of `[A-Za-z0-9._~-]` that does not start with `-`, with a password of the same characters only in an http or git URL. A stand-in ssh showed that git hands an ssh URL's whole user info to ssh: `ssh://a:b%2F@github.com/o/r` made git run `ssh a:b`. So an ssh remote with a password names no repository, which the coordinator agreed. A test now asks git, through that stand-in, which host each accepted ssh spelling connects to, over a grid holding every spelling the rounds found. 27f6263ef moves the coverage test's credential from an ssh password to the user, and names an https remote holding a credential by its repository alone.
- 90140a3ff: a pinned read needs the tip to hold every record of the changeset its commit holds, so a disposal after a plan's commit refuses the plan, and a resume reads the tip. [The pinned-read decision](../decisions-archive/2026-12-24-a-pinned-read-needs-every-record-still-at-the-tip.md) amends the freshness rule. Two tests that moved the branch to a commit with fewer records now move it to a later commit with the same records, and check the commit the answer names.
- 01a401eda: a plan file is opened without waiting on a writer and read only as a regular file, up to 16 MiB, from one handle. A FIFO with no writer hung the review until its test timed out, and a link to a device was read without bound.
- 3bd3d8c91: the identity guideline's lens-request entry now says that the change adding `owed` moved `code`, so every lens runs again once.
- 3f91313e2: a test pins that a plan file's handle closes, after a read and after a refusal, which the mutation run found untested.

[2026-12-24-issue-866-final-round-fixes-mutants.json](2026-12-24-issue-866-final-round-fixes-mutants.json) covers 68670392a...3f91313e2 with claims in `record-source.ts` and `owed-answer.ts`: 50 mutants, 30 killed by an existing test and 20 by a test this pass wrote. Of these, 49 ran alone against their named tests at 3f91313e2, each collecting one test that passed unmutated and failed mutated. The last empties the plan read's loop, which then never ends. Its named test, run alone, was still running after 90 seconds and passes unmutated, so it counts as killed by the timeout. The parser's patterns are strings Stryker ignores, so twelve mutants were written by hand and run at 48c3da334, after which `auth.ts` did not change: 11 killed, and 1 equivalent. That one lets an http password hold `%`, which curl decodes only after it has found the host.

## The round on 68670392a...d04b3781f

By the maintainer's ruling of 2026-12-24, "delta merge now", [recorded on pull request #892](https://github.com/melian-agent/melian/pull/892#issuecomment-8050100744), each fix after the last full review is reviewed alone. This branch's own build read that range as `findings`, none blocking, with three acknowledge findings on the parser and two real advisories on tests. The fixes:

- A refused remote's error redacted user info only after a scheme and only to the first `@`, so `melian review` printed the password of `oauth2:TOKEN@github.com:o/r`, a form the allow-list had begun to refuse. It now drops all up to the last `@`. `refused-remote.test.ts` runs each kind of command that reads a remote, and six printed the password before the fix.
- An `http` or `https` remote's user info may be percent-encoded, as when the user is an email address, control characters aside. The coordinator chose it on 2026-12-25, [recorded on the pull request](https://github.com/melian-agent/melian/pull/874#issuecomment-8050397868): git connected such a remote to the host after the `@`. The `git://`, `ssh://` and scp forms stay strict, since git decodes those itself.
- The pinned-read rule had left the tests that a decided review drops its kept commit passing whatever the code did. They now move the branch to a commit with the same records and check which commit was read. With the drop removed, all four fail.
- The FIFO test ends a blocked read itself, so a regression fails the test and does not hang it.

[2026-12-25-issue-866-parser-mutants.json](2026-12-25-issue-866-parser-mutants.json) covers d04b3781f...b300a4cc7 with claims in `auth.ts`: six mutants of the redaction, 5 killed and 1 equivalent. The patterns are strings Stryker ignores, so 27 more were written by hand, and all were killed. Each ran alone against its named test at b300a4cc7, which passed unmutated first.

## The round on d04b3781f...24b9d4028

It read `findings`, none blocking, with one acknowledge finding: no test pinned the redaction across a line break. Tests now pin that, a scheme in upper case, and `%7f` in lower case, and each fails when its part of the pattern is removed. `refused-remote.test.ts` also runs `dismiss`, `telemetry` and `mutants list`. No source file changed.

## The round on 24b9d4028...1251736c7

It read `findings`, none blocking, with two acknowledge findings on one gap: the new `dismiss` and `telemetry` rows of `refused-remote.test.ts` stopped at the pull request's missing refs, before they read the remote. The test now holds those refs, and every row asserts the refusal it prints. With the redaction removed, the 11 rows that print the remote fail. The other two, `doctor` and `coverage --plan`, print fixed text.

## The round on 1251736c7...563ff512c, and one careful round over three ranges

That round read `passed`. But the three rounds from d04b3781f on ran with the head checked out, where triage may put a lens at `quick`, and it did. No quick lens reported anything. At the coordinator's word, one round over d04b3781f...563ff512c replaced them, run from a worktree at another commit, so the policy came from a revision and every lens ran at careful or deep. It read `findings` with three advisories. Two parser cases it named now have tests: an `https` remote with a port and a `git://` one with user info.

776937736 merges `main` with [pull request #858](https://github.com/melian-agent/melian/pull/858); its one conflict, `code-hashes.ts`, was regenerated.

## Fitting the coverage reader's open findings

0337febbf merges `main` with [pull request #892](https://github.com/melian-agent/melian/pull/892). Its conflicts in `coverage.ts`, `change-lenses.ts`, `index.ts` and `design.md` hold both sides, and `code-hashes.ts` is regenerated. What the two needed to work together follows it:

- d1a91f97c: an owed answer reads the policy of files outside the change, as `melian coverage` does since #892. Git merged this without a conflict and dropped it, since the reading had moved into `OwedAnswer.read`. Without it, #892's test e0417a07 fails.
- 2f4b44d7c: the plan parser reads version 2, which names each finding's open sightings, and refuses every other version.
- dfaba3938: a review with `--owed-from` refuses a store holding a finding that stands or has an open sighting. Before, it passed over a finding that was open and no longer stood. A fixed finding's sighting stays open until its debt ends, so the review after a fix is refused too, until [issue #861](https://github.com/melian-agent/melian/issues/861).
- 422e00b0c: a test for #892's `lensNamesByPath`: lens names follow the policy commit when the head and the working tree lack the lens.

[2026-12-25-issue-866-open-findings-mutants.json](2026-12-25-issue-866-open-findings-mutants.json) covers 0337febbf...f9020d670 with claims in `owed-answer.ts`, `commands.ts` and `coverage-plan.ts`: 28 mutants, all killed, each run alone against its named test at f9020d670, which passed unmutated first.
