# A clone's "#7" is its origin's "#7"

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), what its check of a store's repository catches, and where a write goes

Choice: "#7" means pull request 7 of the repository the clone's `origin` names, in every command. A command that reads another store compares it with that repository. `melian coverage`, which answers from a store's records, names the repository it read them for. For a pull request, that is the pull request's own. For a range, it is the `git:` store's, and none when the remote names no GitHub repository or nothing authenticates its server. A range's `dir:` store has none. Anything that gates on such an answer must name the repository it expects. A write to a store goes to the address that was judged, whatever the user's git configuration says of pushes.

Why: the coordinator chose this on 2026-12-25, as its own decision and not a ruling, [recorded on issue #891](https://github.com/melian-agent/melian/issues/891#issuecomment-8055247751), after the first reviews of [pull request #906](https://github.com/melian-agent/melian/pull/906).

## What the check catches, and what it cannot

Melian asks GitHub about the repository `origin` names, so GitHub's answer names that repository again. For example, in a clone whose `origin` is a fork, `melian coverage "#7" --records git:origin` asks about the fork's pull request 7 and reads the fork's records. Comparing the two names catches nothing there.

| Case | What refuses it |
| --- | --- |
| A store read over `http://` or `git://` | The check |
| A remote other than `origin` that names another repository | The check |
| An `origin` that uses a repository's old name | The check, since GitHub answers with the new one |
| A pull request whose head is in a fork | The check, for `review --owed-from` and `coverage --records` |
| A round of one repository relayed from a clone of another | The changeset ID, which hashes the repository and the number |
| Reading a fork's own "#7" in a clone of the fork | Nothing. The answer names the repository, and whatever gates on it must check that name |

## Where a write goes

Git sends a push of a bare URL where a `pushInsteadOf` rule says. The check reads the address git fetches from, so it never saw such a rule, and the relay reported success after writing to another repository. The store now pushes to a remote it names on the command line, with the judged address as its push URL, for which git ignores the rule.

The cost falls on a user who rewrites https to ssh for pushes alone. Their relay now pushes over https, and without an https login it fails as unreachable, with a message that says so. Judging the rewritten address by its repository's name would keep that setup working. Git tells that address only for a remote written in a repository's configuration, so each relay would need a scratch repository, and a second address to keep in step with the first.
