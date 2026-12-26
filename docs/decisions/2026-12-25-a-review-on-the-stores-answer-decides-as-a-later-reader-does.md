# A review on the store's answer decides as a later reader does

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), how its verdict counts earlier findings, which findings publication posts, and what a finding of a removed lens decides
Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), a round whose account names a basis
Amends: [the decision on what the sighting rules settle and leave](2026-12-21-what-the-sighting-rules-settle-and-leave.md), a finding whose lens the policy no longer has for any file
Amends: [the decision that an earlier round's report is judged with this round's own](2026-12-25-an-earlier-report-is-judged-with-this-rounds.md), the verdict that counted no carried finding
Amends: [the decision that a quick run's report stays advice](2026-12-25-a-quick-report-stays-advice.md), which reports are advice once a lens no longer covers their file
Amends: [the dismissal decision](2026-10-04-dismissal.md), when the verdict of a round whose account names a basis counts a dismissal
Amends: [the decision on what a dismissal record holds](2026-11-16-a-dismissal-record-holds-what-melian-dismiss-stored.md), how `RecordedRound` reads a set holding a dismissal filed under another finding

Status: for [issue #861](https://github.com/melian-agent/melian/issues/861) and [issue #862](https://github.com/melian-agent/melian/issues/862). The maintainer ruled on 2026-12-24, in the coordinator's session, "861 findings follow review": `melian findings` keeps a dismissal across a push by the same rule as the review, for a round that names a basis. The coordinator accepted the rest [on the issue](https://github.com/melian-agent/melian/issues/861#issuecomment-8058773264) on 2026-12-25; that is its choice of approach, not a ruling.

## Problem

`melian review --owed-from` reads only the files earlier rounds left owed. Its own findings are then a part of the answer: a blocking finding in a covered file is in an earlier round's record. Until now the review refused any store that held one.

Two readers must agree on the verdict. The review decides it on the host, and `melian findings` decides it later from the records. Two rules, one for each, drift apart.

Example: round one reports a wrong result in `a.ts` and blocks. A push changes `b.ts`. Round two owes only `b.ts` and finds nothing. If round two counted only its own findings it would pass, and `melian findings` would block.

## Decision

A review with `--owed-from` makes its records before its verdict. It reads them beside the store it acted on, through the coverage reader that `melian findings` uses, and decides from that answer. The rule is written once, in `packages/pipeline/src/settled-round.ts`, for every round whose account names a basis. Any other round decides as before.

1. **The coverage reader settles each report alone.** A lens's report that stands, this round's or an earlier one's, is dismissed, refuted, verified, advice or open. The verdict reads that state and works out none of its own. A static or guardrail finding is dismissed by the same rule of lines, or live.
2. **The round is not reviewed** while a file is owed, while a report of planted text is unanswered, while any report is open, whichever round made it, or when a check in the round's records did not run. The findings are still shown.
3. **A closed report does not speak while another report of its finding is live.** Each live report is capped first, advice at advisory, and then the strictest speaks. When two verifiers confirm one report at different severities, the stricter counts. A finding with no live report reads dismissed when dismissals close every report, and refuted otherwise.
4. **Dismissals come from the store the review read,** never from the host's own store, nor from the store the review writes to. The verifier is asked about a finding that only this host holds dismissed. A later reading also counts the dismissals made since.
5. **An unanswered report of planted text is shown,** even when a deeper run settled it or the text is gone, so there is a finding to dismiss. Only a dismissal as a false alarm answers it, by [the planted-text decision](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md).
6. **Which of several dismissals counts** follows [the decision on the lines a dismissal cites](2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md).

**`melian dismiss` records the dismissal and does not decide such a round.** It says so. Share the dismissal, then run the same review again, and that review decides with it. `melian publish` refuses the verdict until then, because the findings have moved since. This is [the coordinator's choice of 26 December 2026](https://github.com/melian-agent/melian/pull/937#issuecomment-8080235199), and not a ruling. The first version decided the round again on the host. Three of the six first reviews broke it: a dismissal nobody had shared turned the host's verdict to a pass that no other reader gave, and a file owed because of a false alarm stayed owed. Every fix rebuilt more of the coverage reader's work on the host.

**A dismissal record filed under another finding than its own is skipped,** and takes nothing away from the dismissal it names. `melian findings` prints how many it skipped. Before, one such record made the whole round read not reviewed. The coordinator accepted the change on 25 December 2026; that is not a ruling. A skipped record closes no finding. The dismissal it named as replaced counts again, which can pass a round, and that dismissal is one a person made for that finding.

## Publishing

`melian publish` posts a finding from an earlier round as it posts this round's own. It matches by finding ID, so a finding already on the pull request gets no second comment. This needed no new code: publication reads the verdict, and the verdict now holds the finding.

## A lens the team removed

When the team removes or renames a lens on the base, the findings it made before become advice. They stay visible and hold no pull request. The maintainer ruled so on 26 December 2026, his time, in the coordinator's session: ["Removed lens advises"](https://github.com/melian-agent/melian/issues/861#issuecomment-8072645023). An injection report is not covered: it still waits for a person.

A lens is removed when the policy's tier no longer runs a lens of its name, or no folder of the policy's commit defines one. The answer comes from the policy alone, never from which files the lens covers. This reading of "removed" is the builder's choice, which the coordinator agreed on 25 December 2026; it is not part of the ruling.

A push can move a file out of a lens's reach, and that must not turn a finding into advice. So a finding whose lens the policy still has, but no longer for that file, waits for a dismissal as before. That holds whatever the lens's level asks elsewhere: another changed file, whose version of the lens has no verifier, once made such a finding advice. A report of such a lens that a verifier once judged stays open even after its lines change, so moving the file and then editing it drops nothing. A fix check that finds the report still stands is such a judgement, and one that confirms the fix is not. [The coordinator chose this rule](https://github.com/melian-agent/melian/pull/937#issuecomment-8082999345) on 26 December 2026; it is not a ruling.

Two limits. While the report's lines are as they were, a dismissal closes it. Once they change, no dismissal does, even for a report that is fixed. [Issue #889](https://github.com/melian-agent/melian/issues/889) will let a dismissal name it, and [issue #895](https://github.com/melian-agent/melian/issues/895) will check it. Until then it ends only when the lens covers the file again or the policy removes the lens. That fails closed. And where a lens of the same name still covers the file, the policy's settings decide, judged or not, by [the decision on quick reports](2026-12-25-a-quick-report-stays-advice.md). The report is advice when no version of the lens, over its own file or a changed one, has a verifier at its level. The base's policy says so, and the push does not.

A quick report nobody judged stays advice, by the ruling on quick runs. That leaves one gap: where the policy has a verifier for `quick`, a report its verifier never reached becomes advice if its file moves out of the lens's reach.

Two results follow. A report a verifier once refuted shows as advice too, since no claim is read for a lens the policy lacks. And once its file changes, the advice goes, as any advice does.

## What this gives up

- **A finding only an earlier round reports cannot be dismissed on this host.** `melian dismiss` refuses, says why, and names [issue #889](https://github.com/melian-agent/melian/issues/889), which lets a dismissal name a report in the store.
- **Stricter than a full review.** One open report in any covered file leaves the round not reviewed, though this round's own work was clean.
- **A dismissal needs a second run.** That review asks no model again for a file whose records reached the store. A lens still owed a file runs again, since the dismissal changed the answer its run is keyed by.
- **More work before the verdict.** The review reads the store's answer a second time, with its own records added.

## Tests

- `packages/cli/test/basis-round.test.ts` runs a review against a real shared store and relays its records. It holds that `melian findings` then decides the same. The cases are a carried finding, an open one refuted, confirmed or unjudged, dismissals in and out of the store, and a static check whose record withholds its result.
- `packages/pipeline/test/basis-verdict.test.ts` holds the cases a fresh agent wrote to break the rule.
- `packages/pipeline/test/adjudication-static-reopen.test.ts` reopens a task that main's version 9 code stored.
