# A dismissal holds only at the entries it states

Amends: [the dismissal decision](2026-10-04-dismissal.md), when the host's lifecycle reopens a dismissal
Amends: [the decision that a dismissal carries to a restatement](2026-11-08-dismissal-carries-to-restatement.md), a root's stated entries must hold now
Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), a dismissal that states no entries holds nowhere

Status: the maintainer's ruling R3, given on 2026-12-12 in the coordinator's session and recorded [on issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7649734409): "if the code for the original finding has changed, e.g. the new finding is on a different code, then it is a new finding, and the previous dismissal is irrelevant." [The plan](https://github.com/melian-agent/melian/issues/775#issuecomment-7649757747) the coordinator accepted applies it to the lifecycle and `RecordedRound` as well as to inheritance. [Issue #807](https://github.com/melian-agent/melian/issues/807) builds it. The mechanism for each reader below is the builder's, written before any code for the coordinator's review.

## Problem

[The coverage reader](2026-12-12-coverage-reader-rules.md) applies a dismissal only while the files it rests on are at the entries it stated. Three older readers on the host decide by the trigger alone: the lifecycle that reopens a dismissal, inheritance through restatement, and `RecordedRound`. So the host and the reader can disagree about one finding.

Example: a finding on `a.ts` cites `lib/x.ts`, and the maintainer dismisses it. A push changes `lib/x.ts` and leaves `a.ts` alone. The trigger is unchanged, so the host keeps the dismissal. The reader shows the finding live, because the code it rests on changed.

## The rule

A dismissal holds only while all three of these are true:

1. It states entries: the tree entries, at the dismissed revision's base and head, of each file its sighting cites and each file that mitigates it. A dismissal made before Melian asked for a kind states none.
2. Each of those files is at the entries the dismissal stated, now.
3. The sighting it is tested against cites exactly the files the dismissal cites, no fewer and no more.

Each reader applies the rule on top of its own rules, so the rule only ever takes a dismissal away. One comparison of stated entries with present ones serves all of them, the reader's `same`, moved where the host's readers can import it. The rule lives in one function the three host readers call.

## Where each reader gets the present entries

### The lifecycle

`reopenDismissals` runs in the commit that follows the revision's checks and lenses, before the verifier is asked. It now also takes the present entries.

- **Where they come from.** Before that commit, the review reads a snapshot of the findings document. It collects the paths of every dismissed finding's stated entries and asks git for their entries at the revision's base and head with `TreePairs.ofPaths`, as `melian dismiss` reads its entries before its own commit. Inheritance reads its roots' entries from this same read.
- **When.** Outside the transaction, since a transaction cannot run git, and once per review. The commit receives the entries as data.
- **When git cannot answer.** The review ends not reviewed and changes no lifecycle. A transient failure must not reopen a dismissal for good. Nor may it keep one that cannot be shown to hold.
- **A dismissal the read did not cover.** A `melian dismiss` that lands between the snapshot and the commit names paths the read lacks. The commit cannot show that dismissal holds, so the review ends not reviewed and leaves the lifecycle as it is. A second review reads the new paths.
- **What the commit does.** It tests only the sightings of the producers the review selected, as the verdict reads them. It reopens a dismissed finding sighted there when the trigger rule reopens it, as today, or when any condition above fails. A dismissal with no stored trigger, which `reopenDismissals` skips today, is no longer skipped: it states no entries, so condition 1 reopens it. A reopened finding then reaches the verifier like any live finding.
- **`upsertFinding`.** It keeps its trigger rule and gains nothing. `reopenDismissals` sees every sighting at the revision, `upsertFinding`'s included, before the verdict. Adding git to each lens's commit would add a read per report for no change in the verdict.

### Inheritance through restatement

`Predecessors` already runs outside any transaction and reads git for each root's line map.

- **Where.** The root's stated entries come from its lifecycle. The present ones come from the lifecycle's read above, which covers every dismissed finding, roots included; `Predecessors` receives it when it opens.
- **The rule.** A root passes on its dismissal only while conditions 1 and 2 hold for it now, and every file the restatement cites is one the root cites. A restatement after a change to any of the root's cited files is a new finding, as R3 rules.
- **What is left of the restatement decision.** With whole-file entries, condition 2 holds only when the root's own file has the same content at the dismissed head and now, so the root's line map is the identity. What still decides inheritance is the rest of that decision: the same rule and file, a region that overlaps, a proof that holds the defect's, and the verifier's judgement of sameness.
- **When git cannot answer.** The review ends not reviewed, as the lifecycle's does, since both rest on the one read.

### `RecordedRound`

`RecordedRound.contents()` is synchronous and holds no clone, so it reads no git, and needs none.

- **Where.** A shared dismissal already holds only at the revision it was made at: any round since, at another revision, ends it. A revision names its base and head, so at that revision each file's entries are the ones the dismissal stated, if its writer read them truly. The present entries are therefore the round's own records. Each lens sighting of payload version 4 states the entries of the files it cites.
- **The rule.** A version 1 dismissal record holds nowhere. A version 2 record holds only while each sighting of its finding in the rounds since it cites exactly the files it cites. Where a sighting states entries, they must equal the dismissal's.
- **When.** When `contents()` reads the round's records, as the trigger rule does now.
- **When records cannot answer.** Each check record's sightings state no entries, so they are compared by path alone. A record set that cannot place the rounds since a dismissal already leaves the finding live.

## Old dismissals

The coordinator counted the maintainer's host stores on 2026-12-13, [on the issue](https://github.com/melian-agent/melian/issues/807#issuecomment-7669809015). They hold 530 dismissals: 516 state no entries, 401 of them in 98 pull request stores and 115 in 31 range stores. Only 14 state entries.

Each of the 516 stops holding the next time something reads it under this rule. Its finding then shows again until the maintainer dismisses it with `--kind`, which `melian dismiss` has required since the dismissal kinds landed. No new dismissal states no entries.

That read comes only when something reads the dismissal again: a review of that changeset, a stored round read by `RecordedRound`, or the coverage reader, which already applies it. Nothing rewrites a stored lifecycle in place. `melian findings` shows such a finding as dismissed until the next review of its changeset reopens it. Nearly all 516 belong to pull requests that have merged, which no one reviews again, so the cost lands on the few open pull requests. Each of those pays once, by dismissing again with a kind.

Migrating them was considered and refused. A kind is the maintainer's judgement and the entries are a reading of git at the dismissed revision. Neither can be supplied after the fact without guessing what he meant or what the code was.

## With a host review that reads the reader's answer

[The decision for issue #805](https://github.com/melian-agent/melian/pull/857) makes a host review with `--records` take the reader's answer as its verdict. A finding dismissed only in the local store still counts against that answer. This decision does not contradict it, because the two narrow different things. #805 says where a dismissal must live to count against a shared answer: in the shared records the reader reads. This decision says when a dismissal holds at all: only at the entries it states. A local dismissal that would hold under this rule still does not count against the reader's answer, by #805. A shared one that fails this rule holds nowhere, by this decision, whichever reader asks. Neither makes a dismissal hold that the other refuses.

## What changes in stored shapes and keys

Nothing. No stored shape gains a field or a version, and no key changes. The lifecycle already keeps `dismissedCited` and `dismissedMitigating`, and a version 2 dismissal record already states `cited` and `mitigating`. The rule changes when the dismissal identity in [the identity guideline](../guidelines/identity.md) decides that a dismissal applies, so that row's text changes and no new row is owed.

## Tests

- The five cases [issue #762](https://github.com/melian-agent/melian/issues/762) moved from [issue #757](https://github.com/melian-agent/melian/issues/757), in `packages/pipeline/test/coverage-reader.test.ts`, assert that the host's answer is the reader's.
- The lifecycle: a dismissal reopens when a cited or mitigating file changes and its own file does not; one with no entries reopens; a git failure, and a dismissal the read did not cover, end the review not reviewed with the lifecycle unchanged; a sighting of a producer the review did not select reopens nothing.
- Inheritance: a root whose cited file changed passes nothing on, and neither does one whose restatement cites a file the root does not.
- `RecordedRound`: a version 1 record holds nowhere. A version 2 record holds while each sighting since cites its files at its entries, and not when one cites another file or other entries.

## Why

One rule decides whether a dismissal applies, so a host and a reader of shared records cannot disagree about a finding. The rule follows R3: a dismissal answered the code it cited, and only that code.

## What this gives up

- The 516 dismissals with no stated entries show again at the next review of their changesets.
- A restatement no longer inherits after a push that touched any of the root's cited files. Most restatements follow such a push, so most need a dismissal of their own.
- A review whose git read fails, or that races a `melian dismiss`, ends not reviewed where today it would pass.
