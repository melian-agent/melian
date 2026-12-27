# Issue 806: the pooled status, on the check that a fix worked

For [issue #806](https://github.com/melian-agent/melian/issues/806). [Pull request #944](https://github.com/melian-agent/melian/pull/944) took in [#936](https://github.com/melian-agent/melian/pull/936), and with it [#939](https://github.com/melian-agent/melian/pull/939), which has a verifier check a fix.

- **A test runs the whole path of a fix.** One review finds a problem and the status is `failure`. A push fixes it, and a review of what is owed alone turns the status to `success`. It does not on a fix the verifier says did not work, one the lens reports again, or one no lens has read.
- **A status says what it waits for within what GitHub shows.** GitHub shows 140 characters. A record's ID filled them before the reason came, so the ID now comes last.

## Tried again on the same five pull requests

Read only, at `5e2add837`, on the records of 27 December 2026. None passes, [#924](https://github.com/melian-agent/melian/pull/924) among them, which did the day before.

| Pull request | Reads owed | Findings that wait for a verifier | For a person | For the change to be undone |
|---|---|---|---|---|
| [#900](https://github.com/melian-agent/melian/pull/900) | 18 of 48 | 51 | 0 | 3 |
| [#909](https://github.com/melian-agent/melian/pull/909) | 21 of 110 | 11 | 1 | 1 |
| [#923](https://github.com/melian-agent/melian/pull/923) | 5 of 40 | 15 | 1 | 0 |
| [#924](https://github.com/melian-agent/melian/pull/924) | 0 of 24 | 3 | 2 | 0 |
| [#927](https://github.com/melian-agent/melian/pull/927) | 10 of 24 | 30 | 0 | 7 |

The cause is one change. #939 added to the verifier's instructions, and an answer counts only for the instructions it was given. So every answer made before it lapsed, on every pull request. One review of what is owed asks again.

What it does not ask again is a finding a probe proved, since the probe's evidence is in its own round alone. [The fix check decision](../decisions/2026-12-26-a-verifier-and-a-second-read-check-a-fix.md) leaves those to a person. `main` changed those instructions in three merges in the month before. [Issue #963](https://github.com/melian-agent/melian/issues/963) plans to let old answers stand.

Earlier counts in this work came from a clone whose history began on 29 November, so its oldest commit seemed to change every file. The decision now holds counts from the whole history. No conclusion changed. There were 190 such findings, on 51 of the 120 pull requests with records.

## Tried a third time, with old answers standing

[Pull request #965](https://github.com/melian-agent/melian/pull/965) is in, for [issue #963](https://github.com/melian-agent/melian/issues/963): a verifier's answer outlives a change to its instructions. The same five pull requests, read only, at `e639284f3`:

| Pull request | Reads owed | Findings that wait for a verifier | For a person | For the change to be undone | Status |
|---|---|---|---|---|---|
| [#900](https://github.com/melian-agent/melian/pull/900) | 18 of 48 | 35 | 0 | 3 | `error` |
| [#909](https://github.com/melian-agent/melian/pull/909) | 21 of 110 | 7 | 0 | 1 | `error` |
| [#923](https://github.com/melian-agent/melian/pull/923) | 5 of 40 | 6 | 0 | 0 | `error` |
| [#924](https://github.com/melian-agent/melian/pull/924) | 0 of 24 | 0 | 0 | 0 | `success`, 4 findings to acknowledge |
| [#927](https://github.com/melian-agent/melian/pull/927) | 10 of 24 | 21 | 0 | 7 | `error` |

The issue had predicted each count of findings. What still waits had its code changed after it was judged.

## A change that must merge its base first

[Pull request #956](https://github.com/melian-agent/melian/pull/956) stops such a round before it reviews, so it relays no records. The status then said that the round's records were lost, and to start a new round, which would stop again. The round job now hands on the commit to merge, and the status says to merge the base branch. The test failed first with the old words. No state changes: it is `error` either way.
