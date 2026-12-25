# The relay and coverage read a pull request's records from its own repository alone

[Issue #891](https://github.com/melian-agent/melian/issues/891) and [issue #793](https://github.com/melian-agent/melian/issues/793). `melian review --owed-from` judged the store it read, and `melian records relay` and `melian coverage --records` did not. All three now use one check, `RecordSource.ofRepository`: the remote, by the URL git resolves, must name the repository GitHub's answer puts the pull request in, over https or ssh.

- f8e02599e: the relay refuses a clone whose `origin` is another repository, no GitHub repository, or read over `http://` or `git://`, before it opens the store, with `--check` too. Before, it relayed to all three and exited 0. A fork's pull request still relays, since the relay judges where the records go and not where the head is.
- 0c7b4f79f: `melian coverage "#N" --records` asks GitHub which repository the head came from. It refuses a fork's head, a head GitHub names no repository for, and a store that is not the pull request's own. Before, it counted a fork's unsigned records, and read any remote. With no `--records` it asks GitHub nothing. A range names no pull request, so its remote is read as given.

The coordinator chose to ask GitHub, and to leave ranges as they are, on 2026-12-25, [recorded on issue #891](https://github.com/melian-agent/melian/issues/891#issuecomment-8054091866). `melian findings --records git:<remote>` arrives with [pull request #898](https://github.com/melian-agent/melian/pull/898), and whichever merges second gives it this check.

The relay's tests used a path as `origin`, which the check refuses. They now use the repository's GitHub address, served by a stand-in ssh in `test/fixtures/github-remote.ts`. The two credential tests serve http from the test's own server, so they alone skip the check.

[2026-12-25-issue-891-mutants.json](2026-12-25-issue-891-mutants.json) covers 94e97e4ea...0c7b4f79f with claims in `record-source.ts`, `relay.ts` and `coverage.ts`: 32 mutants, all killed, 6 by a test written here. Each ran alone against its named test at the commit after, which adds one test and no source.
