# Delta review is computed from records

Amends: [the coverage decision](2026-12-07-delta-review-is-coverage-by-file-content.md), retires "only the lens's latest record for a file covers it", the coverage document, and per-file lens selection
Amends: [the shared record decision](2026-11-13-shared-record-behind-a-store-port.md), what a dismissal record states, which dismissals one supersedes, and the new withdrawal kind

Status: the rules are on [issue #732](https://github.com/melian-agent/melian/issues/732#issuecomment-7608095419). The maintainer answered its three open points on 2026-12-11, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/732#issuecomment-7608848729): "reader decides", "present state only" and "accept". The coordinator answered the plan's questions in [this comment](https://github.com/melian-agent/melian/issues/732#issuecomment-7608419432); those answers are not rulings. On 2026-12-11, in [issue #754](https://github.com/melian-agent/melian/issues/754), the maintainer ruled "refuse such names": Melian refuses a change that holds a path that is not valid UTF-8, or one that `visibleText` escapes, so a record may key a file by its stored path. The first pull request, for [issue #756](https://github.com/melian-agent/melian/issues/756), builds the dismissal and withdrawal rules below. This file grows as each pull request of [the plan](https://github.com/melian-agent/melian/issues/732#issuecomment-7608863285) lands.

## Problem

[Pull request #742](https://github.com/melian-agent/melian/pull/742) keeps coverage in a document that one host writes in order: epochs, a sequence, and only the latest record for a file covering it. Two hosts that finish rounds in different orders then disagree about what is covered. A round that crashed between staging and promotion leaves state that only that host can read. Example: an older head's round finishes after a newer head's, and its record becomes the latest, so a file the newer round read reads owed.

## The rule

Every answer, covered or owed, standing or gone, dismissed or live, is a function of the records alone and each file's present state, which the reader computes from its own clone. No answer depends on the order records arrive in, and deleting every derived document changes none. A record states what its writer was shown; it is never checked again against the revision it was made at.

## A dismissal states what it judged

A dismissal record of payload version 2 holds:

- `kind`: `false-positive`, `wont-fix` or `mitigated-elsewhere`. `melian dismiss` requires `--kind` for every new dismissal.
- `mitigatedBy`: the mitigating paths, sorted, present only for `mitigated-elsewhere`, and never empty there. `--mitigated-by <path>` gives one and may repeat. A path with no entry at the head is refused before anything is written.
- `cited`: the base and head tree entries of every path the finding cites, as `FindingCitation.from` lists them.
- `mitigating`: each mitigating path's entries at the merge base and the head when the dismissal is made. It is kept apart from `cited`, since no sighting cites a mitigating path: `cited` must match a standing sighting, and each `mitigating` entry must equal that path's entry now.

The kind joins no key. A version 2 dismissal supersedes only a version 2 dismissal of the same finding whose `cited` is equal. So two dismissals of one finding at different states both stand, each where its own sighting stands, and a store cannot lose an earlier state's dismissal.

A version 1 dismissal states no entries. Once the reader decides, in the third pull request, it applies nowhere, and a finding dismissed before this work shows again until it is dismissed again with a kind. This fails closed.

## A withdrawal

`melian dismiss <target> <id> --withdraw --reason "..."` withdraws the dismissal that applies now. It is refused when none applies, when the finding only inherits its dismissal from another, and with `--kind` or `--mitigated-by`. The finding is live again, the verdict is decided again, and the finding's history keeps the withdrawn dismissal with who withdrew it, why and when. With `--records`, it writes a record of the new kind `withdrawal`, keyed by the ID of the dismissal record it withdraws, holding who, why and when. It dismisses nothing and supersedes nothing. A dismissal applies until a withdrawal names it.

## What it costs

Every finding dismissed before this work owes a second dismissal, with a kind, once the reader decides. A dismissal at one state does not carry to another state of the same finding: each state is dismissed on its own.
