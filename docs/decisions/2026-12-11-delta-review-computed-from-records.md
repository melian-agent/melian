# Delta review is computed from records

Amends: [the coverage decision](2026-12-07-delta-review-is-coverage-by-file-content.md), retires "only the lens's latest record for a file covers it", the coverage document, and per-file lens selection
Amends: [the shared record decision](2026-11-13-shared-record-behind-a-store-port.md), what a dismissal record states, and which dismissals one supersedes
Amends: [the dismissal decision](2026-10-04-dismissal.md), the command takes `--kind`, and `--mitigated-by` with `mitigated-elsewhere`

Status: the rules are on [issue #732](https://github.com/melian-agent/melian/issues/732#issuecomment-7608095419). The maintainer answered its three open points on 2026-12-11, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/732#issuecomment-7608848729): "reader decides", "present state only" and "accept". The coordinator answered the plan's questions in [this comment](https://github.com/melian-agent/melian/issues/732#issuecomment-7608419432); those answers are not rulings. On 2026-12-11, in [issue #754](https://github.com/melian-agent/melian/issues/754), the maintainer ruled "refuse such names": Melian refuses a change that holds a path that is not valid UTF-8, or one that `visibleText` escapes, so a record may key a file by its stored path. The first pull request, for [issue #756](https://github.com/melian-agent/melian/issues/756), builds the dismissal rules below. This file grows as each pull request of [the plan](https://github.com/melian-agent/melian/issues/732#issuecomment-7608863285) lands.

## Problem

[Pull request #742](https://github.com/melian-agent/melian/pull/742) keeps coverage in a document that one host writes in order: epochs, a sequence, and only the latest record for a file covering it. Two hosts that finish rounds in different orders then disagree about what is covered. A round that crashed between staging and promotion leaves state that only that host can read. Example: an older head's round finishes after a newer head's, and its record becomes the latest, so a file the newer round read reads owed.

## The rule

Every answer, covered or owed, standing or gone, dismissed or live, is a function of the records alone and each file's present state, which the reader computes from its own clone. No answer depends on the order records arrive in, and deleting every derived document changes none. A record states what its writer was shown; it is never checked again against the revision it was made at.

## A dismissal states what it judged

A dismissal record of payload version 2 holds:

- `kind`: `false-positive`, `wont-fix` or `mitigated-elsewhere`. `melian dismiss` requires `--kind` for every new dismissal. A command written to the dismissal decision, such as `melian dismiss "#123" <id> --reason <text>`, exits `64` with `dismiss needs --kind, one of false-positive, wont-fix, mitigated-elsewhere, to say why the finding does not stand`, before anything is written; a script adds the kind.
- `mitigatedBy`: the mitigating paths, sorted, present only for `mitigated-elsewhere`, and never empty there. `--mitigated-by <path>` gives one and may repeat. A path with no entry at the head is refused before anything is written.
- `cited`: the base and head tree entries of every path the finding cites, as `FindingCitation.from` lists them.
- `mitigating`: each mitigating path's entries at the merge base and the head when the dismissal is made. It is kept apart from `cited`, since no sighting cites a mitigating path: `cited` must match a standing sighting, and each `mitigating` entry must equal that path's entry now.

The kind joins no key. A version 2 dismissal supersedes only a version 2 dismissal of the same finding whose `cited` is equal, and a version 1 dismissal only a version 1 dismissal. So two dismissals of one finding at different states both stand, each where its own sighting stands, and a store cannot lose an earlier state's dismissal.

A version 1 dismissal states no entries. Once the reader decides, in the third pull request, it applies nowhere, and a finding dismissed before this work shows again until it is dismissed again with a kind. This fails closed.

## A lens run states what it was shown

A lens record of payload version 4 states what its run was shown, by [issue #757](https://github.com/melian-agent/melian/issues/757). Its `delivery` holds the coverage version, the number of merge bases, and each file shown: its prompt carried the file whole, or `read_diff` delivered any row of it. Each file has its stored path, its base and head entries, the hash of its diff rows, whether the run saw every row, and its policy digest for the lens. Each sighting holds `cited`, the entries of every path the finding cites, and a verification record of version 4 holds the same on each claim. A record states only what its writer saw; the reader decides from it.

A run is shown a file by its prompt or by a tool call, so the record names both. A run an older Melian created kept no record of what its prompt carried, so its `delivery` is `null`, and the reader owes its files again. A change whose changed files have names git gives by bytes, or names that would print as something else, is refused before any lens runs, by [pull request #764](https://github.com/melian-agent/melian/pull/764), so every file a run is shown has entries. A finding cites a file only by evidence Melian read at that exact path, and the entries come from the same exact path, so `cited` always names the file the finding read, even beside an unchanged file whose name git gives by bytes.

## The reader

`CoverageReader`, by [issue #762](https://github.com/melian-agent/melian/issues/762), reads these rules from a record set and each file's present state, and `melian coverage --records dir:<path>` prints its answer. It counts a lens record only when a round of its revision names it in `read`. The maintainer ruled on two points on 2026-12-12, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/762#issuecomment-7648402732). A run that met an injection covers nothing, for good, until a dismissal with equal `cited` lifts it. A run its budget ended still covers what it read whole, and the answer counts such reads. With no single merge base equal to the revision's base, every file is owed. No round, verdict or status reads the answer yet.

## A withdrawal

A dismissal is withdrawn by a record that names it: a record of the kind `withdrawal`, keyed by the ID of the dismissal record it ends, holding who withdrew it, why and when. A dismissal applies until a withdrawal names it. A withdrawal decides which dismissal records it names from the record set, never from one host's history of the finding. The command, `melian dismiss --withdraw`, arrives with [issue #760](https://github.com/melian-agent/melian/issues/760). [Pull request #758](https://github.com/melian-agent/melian/pull/758) first built it from local state, and two review rounds each found another case where that state and the shared records disagree, so it was taken out.

## What it costs

Every finding dismissed before this work owes a second dismissal, with a kind, once the reader decides. A dismissal at one state does not carry to another state of the same finding: each state is dismissed on its own.
