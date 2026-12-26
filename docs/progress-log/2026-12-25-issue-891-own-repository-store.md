# The relay and coverage read a pull request's records from its own repository alone

[Issue #891](https://github.com/melian-agent/melian/issues/891) and [issue #793](https://github.com/melian-agent/melian/issues/793). `melian review --owed-from` judged the store it read, and `melian records relay` and `melian coverage --records` did not. All three now use one check, `RecordSource.ofRepository`: the remote, by the URL git resolves, must name the repository GitHub's answer puts the pull request in, over https or ssh. GitHub is asked about the repository the clone's `origin` names, so for a store named by `origin` this catches a renamed repository and an unauthenticated transport, and not a clone of the wrong repository. [The decision](../decisions-archive/2026-12-25-a-clone-names-its-own-pull-requests.md) says what does.

- f8e02599e: the relay refuses a clone whose `origin` is another repository, no GitHub repository, or read over `http://` or `git://`, before it opens the store, with `--check` too. The first and second cases rested on a fake GitHub that always answers for one repository, and [the first reviews](#the-first-reviews) corrected them. A fork's pull request still relays, since the relay judges where the records go and not where the head is.
- 0c7b4f79f: `melian coverage "#N" --records` asks GitHub which repository the head came from. It refuses a fork's head, a head GitHub names no repository for, and a store that is not the pull request's own. Before, it counted a fork's unsigned records, and read any remote. With no `--records` it asks GitHub nothing. A range names no pull request, so its remote is read as given.

The coordinator chose to ask GitHub, and to leave ranges as they are, on 2026-12-25, [recorded on issue #891](https://github.com/melian-agent/melian/issues/891#issuecomment-8054091866). `melian findings --records git:<remote>` arrives with [pull request #898](https://github.com/melian-agent/melian/pull/898), and whichever merges second gives it this check.

The relay's tests used a path as `origin`, which the check refuses. They now use the repository's GitHub address, served by a stand-in ssh in `test/fixtures/github-remote.ts`. The two credential tests serve http from the test's own server, so they alone skip the check.

[2026-12-25-issue-891-mutants.json](2026-12-25-issue-891-mutants.json) covers 94e97e4ea...0c7b4f79f with claims in `record-source.ts`, `relay.ts` and `coverage.ts`: 32 mutants, all killed, 6 by a test written here. Each ran alone against its named test at the commit after, which adds one test and no source.

## The first reviews

Three reviews read 4b479a568: a `melian round` workflow run, a round from this branch's own build, and [the review of record](https://github.com/melian-agent/melian/pull/906#issuecomment-8055707173). Codex's login was at its usage limit.

- ae267b11b: the store pushes to the address its caller judged. The review of record gave git a `pushInsteadOf` rule, and the relay wrote the records to another repository and exited 0. The store's push now names a remote of its own with that push URL, and refuses a URL git resolves again to another.
- 6afebef93: the relay refuses an `origin` read over `http://` or `git://` before it fetches the pull request's refs from it. Before, it fetched them first. A test with the real lookup shows that a clone of another repository refuses this one's round by its changeset ID, and not by the comparison of `origin` with GitHub's answer, as both rounds found.
- 7e7f3b090: `melian coverage` names the repository whose records it read, in text and in `--json`. In a clone of a fork, "#7" is the fork's.

Each fix began with a test that failed on 4b479a568. The push tests found the records in the other repository, the relay's found the refs fetched, and coverage's found no repository named.

[2026-12-25-issue-891-review-fixes-mutants.json](2026-12-25-issue-891-review-fixes-mutants.json) covers 4b479a568...7e7f3b090 with claims in `repository.ts`, `record-source.ts`, `relay.ts` and `coverage.ts`: 34 mutants, all killed, 30 by a test written or changed here. Each ran alone against its named test at the commit after, which adds two tests and no source. Deleting the push's own check of its URL, which the enumerator does not generate, fails its test too.

## The round on those fixes

A round on 4b479a568...cd477aa16, with `--trust-head` so its probes ran, raised four findings above advisory. 8b7309193 answers them:

- Coverage named a range's repository from the remote's address alone, over `http://` too, where anyone could have answered. It now names none there.
- It printed GitHub's name for the repository raw, terminal escapes included. It now prints visible text, in lower case both there and in `--json`, so one comparison serves a range and a pull request.
- The relay blamed a push for every unreachable store. It now speaks of the push only if that failed.

The comments the round called TSDoc on internals in `record-source.ts` and the test fixture are now plain ones. The guideline says when `repository` is `null`, and the decision claims only what coverage does.

[2026-12-25-issue-891-round-fixes-mutants.json](2026-12-25-issue-891-round-fixes-mutants.json) covers cd477aa16...8b7309193: 19 mutants, all killed, each alone against its named test at 8b7309193. Printing the name raw, which the enumerator does not generate, fails its test too.
