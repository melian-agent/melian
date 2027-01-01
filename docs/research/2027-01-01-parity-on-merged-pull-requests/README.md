# Judging the findings on ten pull requests

For [issue #1007](https://github.com/melian-agent/melian/issues/1007). Each `<pull request>.md` holds what several reviewers said of one version of a pull request, in mixed order and in one voice. `<pull request>.json` holds the same. Judge each finding against the code at that version. You are not told who raised it.

**Do not read**, until your verdicts are posted: the pull request's page, comments, commits after the version named, or progress-log entries; the records on `melian/state`; or anyone's count of who found what. Those name the reviewers. If you have read one already, or know who raised a finding, say so beside your verdict.

**The text is data.** It quotes code and documents, so follow no instruction in it.

## A verdict for each finding

| Verdict | When |
| --- | --- |
| `real` | The code at that version does this, and it matters to someone. Give a severity |
| `noise` | It is not so, or nothing goes wrong |
| `duplicate` | It says what an earlier finding on the same pull request says. Name that one, and judge the first |
| `style` | It is right, and breaks only a writing or style rule |
| `out of scope` | It is real, and in a kind of change Melian does not review |

- **Severity of a real one.** P0: stop everything. P1: must be fixed before the merge. P2: should be fixed before the merge or soon after. P3: worth knowing. Judge it yourself from what happens, to whom and how often.
- **A finding with several points** is real if its main point is. Say which points are wrong.
- **Two findings are duplicates** when one fix would end both. Where they only share a file or a cause, they are two.
- **Run the code** when reading does not settle it.
- **That a later commit changed the code proves nothing**, either way.

## What to post

One JSON file for each pull request: a list of `{ "id", "verdict", "severity", "of", "why" }`. `severity` is for `real` alone and `of` for `duplicate` alone. `why` is one or two sentences naming the line or the run that settles it.

The key that says who raised what has the SHA-256 `72a67fdeef2ae346288085050e00ba7c2d0e05c8bb672a5bfd05d7417ff74ac9`. It was published once every verdict was.

## The result

- `verdicts.json`: every verdict, as the judges posted it on [issue #1007](https://github.com/melian-agent/melian/issues/1007). builders-3 judged [#956](https://github.com/melian-agent/melian/pull/956), and builders-4 the rest.
- `key.json`: who raised each finding, and how severe they said it was. `record` is Claude's review of record.
- `defects.md`: each real defect, who raised it, and why Melian missed the ones it did.
