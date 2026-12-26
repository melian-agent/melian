# A skipped check shares the finding it raised

Amends: [STORAGE-21](2026-12-26-a-static-checks-findings-count-and-are-shared.md), what it holds of [A static sighting is proven by its run's stamp](../decisions-archive/2026-11-16-a-static-sighting-is-proven-by-its-stamp.md): what a skipped check's record holds
Amends: [STORAGE-21](2026-12-26-a-static-checks-findings-count-and-are-shared.md), what it holds of [A review counts only its own run's findings](../decisions-archive/2026-11-18-a-review-counts-only-its-own-runs-findings.md): the export of a skipped check
Amends: [FINDING-9](2026-12-26-melian-dismiss-is-the-one-way-to-answer-a-finding.md), what it holds of [A review counts only its own run's findings](../decisions-archive/2026-11-18-a-review-counts-only-its-own-runs-findings.md): the export of a skipped check

Status: the builder's choice of 2026-12-25 on [issue #908](https://github.com/melian-agent/melian/issues/908), between the two its brief allows. It is not a ruling.

## Problem

A check that is skipped can still raise a finding. The mutation check does so when it runs past its timeout: it is recorded as skipped, with a finding that names the lines nobody judged. The host counts that finding. The record it shares said only that the check was skipped, so a reader on another machine never saw the finding.

Example: the policy lets the review pass with `static.mutation` skipped, and makes its finding block. Another check shares an advisory finding on the same file. The host's verdict blocks, and the reader's does not.

## Decision

- A skipped check's record holds the findings the check raised. A reader counts them as the host does.
- The findings need the proof a check that ran needs: the review's own run wrote them, under a request that keyed everything the run read. Without it the check is shared as `failed`, `withheld` or `unkeyed`, with no findings, and a reader reads the round as not reviewed. A review handed bare check records has no run, so its static checks' skips fall here too.
- A skip that raised nothing is shared as before.
- A skipped check's record names no tool version, and its finding does. The export takes the check's findings of any version, as the verdict counts them. The payload check accepts any version Melian writes there. It still refuses a finding from another check.
- A check record never names a lens, a decision question or the verifier, whatever its status. Each has a record of its own kind, which proves more. Example: a forged check record named for a lens would otherwise carry that lens's findings past the proof a lens record owes. The export has never written one for a lens or a question. A review now leaves out a check a host hands in under the verifier's name too.
- A host's own check that is skipped and holds a finding has no proof, so it is shared as `failed`, `withheld`.
- The payload keeps version 1. Every record an earlier build wrote still reads, since the new form only allows findings where a skip had to hold none. There is one exception. A host that called the review with a check of its own named `verifier` got a check record under that name. A reader refuses the whole set of records that holds it, so every round of that pull request then reads as not reviewed, and a new review does not repair it. The rule stands because no such record should exist: no `melian` command hands in such a check, and no Melian package is published for another host to call. An earlier build refuses a record in the new form, so it cannot read the round as passed.

## Why not mark such a check failed

The brief allowed that too: a reader would then read every such round as not reviewed. It needs less code. But the policy gave leave to skip the check, and the mutation check's own finding does not block by default, so a reader would refuse rounds the host passes.

## What this does not change

A failed check shares no finding. Its round reads as not reviewed on every host, whatever it raised.

One limit stands, by the coordinator's choice of 2026-12-25, which is not a ruling. A record an earlier build stored has already lost the finding, and nothing in it says so. A reader takes it at its word, so it can still pass a round its host blocked. Example: an older build shares a round whose mutation run timed out, and an upgraded machine reads it. No merge rests on a reader's answer until [issue #806](https://github.com/melian-agent/melian/issues/806) lands, and this repository's tiers do not run the mutation check. A repository that does run it, with leave to skip it and a policy that makes its finding block, reviews the pull request once more after upgrading. The other way was to read such a skip, one whose cause is `timeout` or `unmutated` and that holds no finding, as not reviewed.
