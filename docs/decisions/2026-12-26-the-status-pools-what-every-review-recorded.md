# The status pools what every review recorded

Amends: [An Actions round sets `melian/review`](2026-11-07-actions-round-sets-melian-review.md), which verdict sets it: every shared record's, not the round's own; and that it sets none over a newer status
Amends: [A round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), how an Actions round is started, and that its report reads the round's own verdict
Amends: [The shared record behind a store port](2026-11-13-shared-record-behind-a-store-port.md), that the worst standing round decides, for `melian/review` alone
Amends: [A missing record stops every review](2026-12-25-a-missing-record-stops-every-review.md), "When a record is gone for good"
Amends: [An account names the resolution policy its round was decided under](2026-11-16-account-names-its-resolution-policy.md), that a round reads not reviewed under another table, for `melian/review` alone

Status: active, for [issue #806](https://github.com/melian-agent/melian/issues/806). It serves promises 5, 7, 13 and 15 of [what Melian promises](../promises.md). The rule is the builder's, which [the coordinator agreed on 26 December 2026](https://github.com/melian-agent/melian/issues/806#issuecomment-8084134981). It is not a ruling. A reader who had seen only the promises page and [the first plan](https://github.com/melian-agent/melian/issues/806#issuecomment-8084115835) broke that plan's rule, and this one is what it asked for.

## Problem

A review can now read only the files earlier reviews left owing. So no one review's verdict speaks for the whole change, and one version of a pull request can hold several.

Weighing the reviews against each other fails. Example: version 1 has a blocking finding, and version 2 does not fix it. A full review of version 2 misses it and passes. A rule that lets one complete review decide turns the status green.

## Choice

**The status is decided from every record the pull request's repository shares, taken together.** It is `success` only when all of these hold for the present version, under the policy of the branch it merges into:

1. No report of planted text is unanswered.
2. No blocking finding is open, whichever version it was found in.
3. No finding waits for a judge.
4. No lens owes a file a read.
5. One review of this version ran every check that is not a lens.

A blocking finding makes it `failure`. Anything else missing makes it `error`, and the description says what. A finding to acknowledge does not fail it, as before.

The coverage reader answers 1 to 4 for any set of records. `RecordedRound.read` takes `pooled`, which hands it every record of the changeset rather than the round's own and those at its basis. A round with no basis is read the same way. So the rule is not written a second time.

**The policy is `main`'s as it is now,** or whichever branch the change merges into. A review that read only what was owed names the policy commit it ran under, and `melian findings` reads it back under that one, by the maintainer's ruling "805 basis policy decides". The status does not, by his ruling "944 current rules" of 27 December 2026, his time, [given in the coordinator's session](https://github.com/melian-agent/melian/pull/944#issuecomment-8098081720). Example: a review passes, and `main` then adds a lens. Someone dismisses a finding, so the status is decided again. Under the review's own policy it would be green, with nothing read by the new lens. So it is `error`, and names the files that lens owes.

**The table that says what blocks is `main`'s too.** Each finding is resolved again by it, whatever table its review ran under. So a rule made stricter blocks an older finding at once, and one made milder stops doing so, with no new review. An earlier form threw out a review whose table had changed. Its findings from checks that are not lenses went with it, since only their own round reports those. Example: a review finds one that blocks, a second review of the same version misses it, and `main` then edits its table. The first review was thrown out, and the second turned the status green. The same held once `main` added a check. Now a review that lacks a check `main` has added since still counts what it found, though it no longer counts as complete. For every change of a rule between block, acknowledge and advisory, the status now says at once what a new review under the new rule then says. The coordinator agreed this on 28 December 2026, as what "944 current rules" means.

So the order in which records land decides nothing. A review that crashed shared nothing and changes nothing. A later review cannot hide a finding by missing it.

**Two things no further review can clear.** The status stays `error` and names the way out:

- **A lost record.** While one is missing every file is owed, by [its decision](2026-12-25-a-missing-record-stops-every-review.md). Open a new pull request from the same branch: its records are its own. The old one's findings do not follow it, and a person decides that openly.
- **Several merge bases.** No read of the change is known to cover it. Merge the target branch in, which always leaves one, and review again.

An earlier form let a full review decide past both. [An attack](https://github.com/melian-agent/melian/pull/944#issuecomment-8094133879) found four ways that turned a status green that should not be, and each patch was one more condition. And neither case had happened. No record was lost in 117 pull requests, and none of the 249 merges since 1 November 2026 had several merge bases. So there is no exception. The coordinator chose this on 26 December 2026; it is not a ruling.

## One command

`melian status review "#N" --records git:<remote>` decides and prints the status, and `--post` sets it. The `melian round` workflow and `melian dismiss` run the same code, so a dismissal moves the status with no review and no model.

- **It names the repository it read.** It refuses a `dir:` store, another repository's store, a fork's head, and a transport that authenticates no server. Then it sets nothing.
- **After it sets a status it decides again,** and sets it again while the answer moved, with the records or with the policy they are judged by. So of two writers, the last to write says what both say.
- **Its description quotes only Melian's own words about the records.** A check's reason can hold what a tool printed, and a status is public.

The workflow's `review` input is `owed` by default. `full` reads everything. `status` runs no review and decides again, for a person whose login may not set a status and for a status a killed job left wrong.

The workflow names the round it relayed, so an answer from GitHub older than that round decides nothing.

When a round's records do not reach `melian/state`, the status is `error` with the cause, whatever the earlier records say. A rerun of the failed jobs alone writes no such `error`, since a later round or a dismissal may have decided the status meanwhile. The round's own verdict is shown in its comment and decides nothing.

A round that stopped because the change must [merge its base first](2026-12-26-merge-the-base-first.md) writes no records either. There the status says that, since a new round would stop again.

## What this changes in trust

The report job handed `MELIAN_STATUS_TOKEN` to `gh` alone. It now also hands it to Melian, in the one step that decides the status. That step is the default branch's build. It reads GitHub's answer for the pull request, git objects, and records that only a writer can add. It reads no comment and runs no head code.

## What this gives up

- **A first full review may not be enough.** A lens can finish without reading a file, and today's status does not say so. On 26 December 2026 this rule was asked about five finished pull requests, without setting anything. One of them, [#909](https://github.com/melian-agent/melian/pull/909), had 16 files' reads missing over its lenses. The other four owed nothing, or only a check that a fix worked. An owed-only review reads what is left.
- **`melian publish` still sets the status from one machine's own review,** and can put green over red. The status can also go green over a red one that a machine published from findings it never shared. Starting a new round could do that before this decision too. Until that issue closes, publish only a review whose `--records` shared it. [Issue #941](https://github.com/melian-agent/melian/issues/941) owns that.
- **A dismissal that lands while a review runs** makes the relay refuse that review's records. [Issue #942](https://github.com/melian-agent/melian/issues/942) owns that.
- **A job killed between setting a status and reading again** can leave an old one. `status` puts it right.
- **A rule made milder on `main` frees older findings at once.** One taken below acknowledge is then only advice, and nobody is asked to read it. A maintainer reads every change to `main`'s `melian.yaml`, so a person did choose the milder rule.
- **A lost record costs a new pull request.** The lost record decision promised that a full review of the same one was enough.
- **A guardrail or static check counts under the rules it ran under.** Example: a review passes, and `main` then adds a guardrail rule the change breaks. The old pass stands, since a review does not record the guardrail rules it read. That was so before this decision too. A new review finds it. The other way round, a finding of a rule `main` has since dropped blocks until a push or a dismissal.
