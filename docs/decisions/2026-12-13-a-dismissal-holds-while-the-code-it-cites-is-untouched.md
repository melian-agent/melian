# A dismissal holds only while the code it cites is untouched

Amends: [the dismissal decision](2026-10-04-dismissal.md), when the host's lifecycle reopens a dismissal, and which revision `melian dismiss` takes
Amends: [the decision that a dismissal carries to a restatement](2026-11-08-dismissal-carries-to-restatement.md), the root's cited code must be untouched now
Amends: [the decision that a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), a version 1 record holds nowhere, and a version 2 record holds only under the rule below

Status:
- **R3**, the maintainer's ruling of 2026-12-12, given in the coordinator's session and recorded [on issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7649734409): "if the code for the original finding has changed, e.g. the new finding is on a different code, then it is a new finding, and the previous dismissal is irrelevant." [The plan](https://github.com/melian-agent/melian/issues/775#issuecomment-7649757747) the coordinator accepted applies it to the lifecycle and `RecordedRound` as well as to inheritance.
- **Three answers of 2026-12-20**, given in the coordinator's session and [recorded on pull request #858](https://github.com/melian-agent/melian/pull/858#issuecomment-7875921010), after [an independent design review](https://github.com/melian-agent/melian/pull/858#issuecomment-7875745788):
  - "807 cited lines": the rule compares the lines a finding cites, mapped through the diff, not whole files;
  - "807 subset": a sighting that cites less than its dismissal is still covered;
  - "807 dismiss newest only".
- **"807 stale review not reviewed"**, the maintainer's answer of 2026-12-20, given in the coordinator's session and [recorded on pull request #858](https://github.com/melian-agent/melian/pull/858#issuecomment-7879326906): a review that a newer revision's review started after ends not reviewed.
- The mechanism for each reader below is the builder's, written before any code for the coordinator's review.

## Problem

[The coverage reader](2026-12-12-coverage-reader-rules.md) applies a dismissal only while the files it rests on are at the entries it stated. Three older readers on the host decide by the trigger alone: the lifecycle that reopens a dismissal, inheritance through restatement, and `RecordedRound`. So the host and the reader can disagree about one finding, and the host keeps a dismissal after the code it answered has changed.

Example: a finding on `a.ts` cites lines 10 to 14 of `lib/x.ts`, and the maintainer dismisses it. A push rewrites line 12 of `lib/x.ts` and leaves `a.ts` alone. The trigger is unchanged, so the host keeps the dismissal, though the code the finding rests on changed.

## Regions

A region is a run of lines in one file, on one side of a revision:
- the finding's own lines, on the head side;
- each evidence location of every claim the finding carries, its own and each other producer's in `otherClaims`, with the side the location names.

Proving hunks are not regions. They are the change itself, and the trigger rule, which stays, already tests them.

**Nothing new is stored.** Every dismissal with a kind already keeps the finding as its dismissed revision showed it, with every location's file, lines and side:
- the lifecycle's `dismissedSighting`;
- a shared record's `sighting.finding`, version 1 and version 2 alike.

The revision key it names gives the base and head the regions were seen at. Each reader derives the regions from that, so no stored shape gains a field or a version. A lifecycle dismissal with a kind but no stored sighting, made before Melian kept one, has no regions to read, and holds nowhere.

The stored finding is the merged winner. It keeps one own span, the winning producer's, and each other producer's evidence, but not the other producers' own spans. So a later sighting from another producer is covered only when its own span lies inside the winner's, by condition 3 below. Two own spans share one ID when their snippets normalise alike, as when one producer cites `foo();` on line 1 and another cites lines 1 to 2, where line 2 is blank. When the winner's span is the narrower one, the other producer's sighting reopens the dismissal at each review, and a new dismissal freezes the same winner. Such a finding cannot be made to stay dismissed, so if it blocks, only a fix clears it. "What this gives up" names this limit.

**A file named with `--mitigated-by` has no lines.** It keeps the whole-file comparison the dismissal already states: its entries at base and head must be unchanged.

## When a region is touched

A head-side region maps from the dismissed head to the present head, and a base-side region from the dismissed base to the present base. Each maps through `LineMap` in core, the zero-context diff restatement already uses, with the attributes of the present review's base, as restatement reads them.

A region is untouched when `LineMap.map` places it. That fails when any of these touches it:
- a changed line inside it, or on the line beside it;
- an insertion or deletion inside it, or at either edge.

This is the one rule restatement already applies, so there is no second one. Lines that only shift, because of edits elsewhere in the file, map cleanly.

These cases are all touched:
- **A moved block.** git detects no moves, so a moved region is a deletion and an insertion.
- **A renamed file.** `LineMap` never follows a rename.
- **A changed file git cannot diff as text.**
- **A path that is not a regular file at either commit**, such as a symlink or a submodule, changed or not. A link's own entry says nothing of the file it points to. At the dismissal's own commit nothing moved, a link's target included, so it holds there, as `RecordedRound` reads it.
- **A merge of `main` that edits a base-side region.**

A path absent at both commits is untouched, and so is a regular file whose tree entry is the same at both, whatever git makes of its text. A deleted file, or a file marked `-diff`, that did not change keeps its dismissal, since none of its lines can have moved. The coordinator agreed this on 2026-12-20, in its session, as inside the maintainer's ruling, not as a ruling. Its choice of 2026-12-24, [recorded on the pull request](https://github.com/melian-agent/melian/pull/858#issuecomment-8047432753), also not a ruling, took symlinks and submodules out of it: an unchanged link can point to a file that changed.

**The line map alone decides; the stored snippet is not compared.** Each evidence location also stores a snippet of its text, but a region `LineMap` places is unchanged text by construction: a zero-context diff lists every changed line. Comparing the snippet would add nothing on the host, and could reopen a dismissal for the wrong reason, since a snippet is cut at 2 KiB and may not hold the region's lines byte for byte. `RecordedRound` holds no clone to read text from in any case. A dismissed head git no longer holds, as after a force push, gives an unmapped map, which counts as touched.

## The rule

A dismissal holds only while all four of these are true:

1. It has a kind, so it is a version 2 dismissal. A dismissal made before Melian asked for a kind holds nowhere.
2. Every one of its regions is untouched now, and every file it names as mitigating is at the entries it stated.
3. Every region a sighting of the finding cites lies inside one of the dismissal's regions, as mapped to now, of the same path and side. Each such region is itself untouched between the dismissed revision and now. A sighting that cites fewer regions, or narrower spans inside them, or comes from another producer, is still covered. A sighting that cites a line outside them, a changed line, or a file or side the dismissal never named, is a new finding, as R3 rules. This is "807 subset" at the grain of lines. The maintainer ruled containment, "807 contain not overlap", on 2026-12-21, in the coordinator's session, as recorded on [pull request #858](https://github.com/melian-agent/melian/pull/858#issuecomment-7898127358).
4. The trigger rule keeps it, as today. It stays because it is stricter where regions are coarse: a policy notice's trigger hashes its whole file, so any edit to that file still reopens its dismissal.

One module derives a finding's regions and decides cover, and all four readers call it: the three host readers here and, later, the coverage reader. The rule only ever takes a dismissal away.

## How each reader applies it

### The lifecycle

`reopenDismissals` runs in the commit that follows the revision's checks and lenses, before the verifier is asked. It now also takes the line maps.

- **Where they come from.** Before that commit, the review reads a snapshot of the findings document. For each dismissed finding, it maps each region's path from the dismissed side to the present one with `LineMap.between`. It reads the entries of each mitigating file with `TreePairs.ofPaths`, as `melian dismiss` reads them before its own commit. Inheritance uses this same read.
- **When.** Outside the transaction, since a transaction cannot run git, once per review. The commit receives the maps and entries as data.
- **When git cannot answer.** A failure git reports, such as a commit the clone lacks, leaves the map unmapped, which counts as touched, as `LineMap` already rules, so the dismissal ends. A git that cannot be started reports nothing about the code, so it ends the review not reviewed and changes no lifecycle, as a failure to read the findings snapshot or a mitigating file's entries does.
- **A dismissal the read did not cover.** One that lands between the snapshot and the commit could only come from `melian dismiss` on this revision, which the next point closes. If the commit still finds one, the review ends not reviewed and leaves it as it is.
- **What the commit does.** It tests the regions only of the sightings of the producers the review selected, as the verdict reads them, and every producer's sighting against the trigger, as `upsertFinding` does. It reopens a dismissed finding sighted there when any condition above fails. It reopens nothing, and the review ends superseded, when another attempt at the same revision has taken the review's lens task. A dismissal with no stored trigger, which `reopenDismissals` skips today, is no longer skipped: it has no kind, so condition 1 reopens it. A reopened finding reaches the verifier like any live finding.
- **`upsertFinding`.** It keeps its trigger rule and gains nothing. `reopenDismissals` sees every sighting at the revision before the verdict, so git in each lens's commit would change nothing.
- **Reopening is stored.** As today, a reopened lifecycle stays reopened. After a revert, the host shows the finding live until it is dismissed again, while the reader, which derives its answer, applies the dismissal again.

### `melian dismiss` takes the newest revision only

`melian dismiss` refuses any revision but the newest the changeset's findings document holds, by "807 dismiss newest only". Otherwise a dismissal made on an older verdict could land after a newer round's reopen commit and escape the rule.

Before this decision, `recordRevision` moved a revision to newest only in the commit that creates a lens task, so a review that attached to an existing task never did. Reviewed at R1, then R2, then R1 again, R1 was newest; a review of R2 then attached, and a dismissal on R1 was still allowed. So every review now records its revision in a commit of its own as it starts, before its lenses run, whether they run afresh, copy or attach.

The record never moves when a review ends. Started at R1, then at R2, with R1 finishing last, a record at R1's end would make R1 newest again, so a dismissal on R1's verdict would pass the check after R2's reopen commit had run without it.

A review whose revision is no longer the newest when it reaches its reopen commit ends not reviewed, and that commit changes nothing. Otherwise R1's review would judge dismissals made on R2 against R1's older code, mapping their regions backwards. The maintainer ruled "807 stale review not reviewed" on 2026-12-20, [recorded on the pull request](https://github.com/melian-agent/melian/pull/858#issuecomment-7879326906).

The adjudication task checks the same thing in the commit that records its verdict, and records none when another revision is newest. R1 can pass its reopen commit and then wait on its verifier while R2's review starts, finishes, and has a dismissal made on it. Without the second check R1 would record a verdict that reads that dismissal untested against R1's code. The coordinator took this as the ruling applied to the second place a stale review records a verdict, on 2026-12-20, in its session, not as a ruling.

One race no longer comes through `melian dismiss`: a root's dismissal replaced at an older revision while a newer review's verifier wave runs. The newer review makes its revision newest as it starts, before any wave, so the command refuses that dismissal. The code that handles the replacement stays as a guard that fails closed, and its tests write the replacement to the store directly.

The cost: while a newer revision is under review, and after it, the maintainer cannot dismiss on an older revision's verdict. He dismisses on the newest. A newest revision whose review has no verdict yet, because it is still running or failed, leaves nowhere to dismiss until a review of it finishes.

### Inheritance through restatement

`Predecessors` already runs outside any transaction, and already maps each root's own lines with `LineMap`.

- **Where.** The root's regions come from its `dismissedSighting`, and its maps from the lifecycle's read above, which covers every dismissed finding, roots included.
- **The rule.** A root passes on its dismissal only while conditions 1 and 2 hold for it now. Every region the restatement cites must overlap one of the root's mapped regions, and be untouched since the root's revision. A restatement keeps overlap, by the maintainer's ruling "807 restatement keep overlap" of 2026-12-21, in the coordinator's session, as [recorded on the pull request](https://github.com/melian-agent/melian/pull/858#issuecomment-7898757951). The two rules differ because the verifier has already judged a restatement, a finding of another ID, the same defect as its root. Its lines differ from the root's by construction, so under containment it would inherit only when it cited fewer of them. The rest of the restatement decision still applies: the same rule and file, a region that overlaps, a proof that holds the defect's, and the verifier's judgement of sameness.
- **When git cannot answer.** An unmapped region is touched, so the root passes nothing on. A failed read of the snapshot or of mitigating entries, or a git that cannot be started, ends the review with no verdict, as the lifecycle's does.

### `RecordedRound`

`RecordedRound.contents()` is synchronous and holds no clone, so it reads no git, and needs none.

- **Why.** A shared dismissal already holds only at the revision it was made at; any round since, at another revision, ends it. At that revision every region maps to itself, so condition 2 holds by construction for regions. Mitigating entries were read at that revision too.
- **The rule.** A version 1 record holds nowhere. A version 2 record holds only while every sighting of its finding, in the rounds since it, cites regions that lie inside the dismissal's regions, compared directly. Every region is untouched at one revision. The trigger rule stays.
- **Which sightings.** For regions, only those each round's account counts, as the verdict and the host's reopen commit count them; every sighting, from any producer, meets the trigger, as on the host. An escalated lens's quick run, whose findings the next level restated, stays in the round's records but out of its account, and the host never tests its sightings either. A round since that names no account has every sighting counted, which tests the dismissal against more, so it never holds where the host's would not. The coordinator agreed this choice on 2026-12-20, in its session, not as a ruling.
- **When records cannot answer.** A sighting whose regions cannot be read holds nothing. A record set that cannot place the rounds since a dismissal already leaves the finding live.

## The coverage reader follows in a second issue

The coverage reader's rule 5 compares a dismissal's whole-file `cited` entries with a standing sighting's. Moving it to regions, the containment rule and the trigger rule touches `coverage-reader.ts`, which [pull request #847](https://github.com/melian-agent/melian/pull/847) is changing, so a second issue, [issue #859](https://github.com/melian-agent/melian/issues/859), does it after [pull request #847](https://github.com/melian-agent/melian/pull/847) merges. That issue also makes the five cases [issue #762](https://github.com/melian-agent/melian/issues/762) moved from [issue #757](https://github.com/melian-agent/melian/issues/757) assert that the host's answer is the reader's.

**One word moves here.** The reader applies a dismissal when *some* standing sighting cites exactly its entries. So when a second lens sights the same finding citing a new file, the reader keeps the dismissal while the host reopens it. That fails open against a host verdict that takes the reader's answer. This issue changes `some` to `every` in `#rests`, with a test, so every standing sighting must match. The one-word change touches no line [pull request #847](https://github.com/melian-agent/melian/pull/847) edits.

**Until the second issue lands**, the reader ends a dismissal on any edit to a cited file, while the host ends it only when a cited region is touched. So the reader can show a finding live that the host holds dismissed. That fails closed: once [issue #805](https://github.com/melian-agent/melian/issues/805) has a review with `--records` take the reader's answer, the cost is a stricter verdict.

The reader can also fail open until then. It compares a sighting's whole-file entries, so when a sighting cites other lines of a cited file that has not changed, the reader still applies the dismissal, while the host reopens it, since those lines lie outside the dismissal's regions. A review with `--records` would then hold dismissed what the host shows live. [Issue #859](https://github.com/melian-agent/melian/issues/859) closes it with the rest of rule 5.

The disagreement in the other direction comes from a revert. The host's reopening is stored, so after a revert the host shows a finding live, while the reader, which derives its answer, applies the dismissal again to code that is back as it was.

## Old dismissals

The coordinator counted the maintainer's host stores on 2026-12-13, [on the issue](https://github.com/melian-agent/melian/issues/807#issuecomment-7669809015). They hold 530 dismissals: 516 with no kind, 401 of them in 98 pull request stores and 115 in 31 range stores, and 14 with a kind.

- **The 516.** Each holds nowhere, as the brief says. It stops holding the next time something reads it under this rule. Its finding then shows until the maintainer dismisses it again with `--kind`, which `melian dismiss` now requires.
  - Cost: one re-dismissal for each such finding on a changeset someone reviews again.
- **The alternative considered.** The 516 could hold by their regions instead, since their stored sightings carry lines too.
  - Cost: a dismissal with no kind would hold on the host, but could never be shared, since a shared dismissal needs a kind. So it would hold on the host and not in a stored round or in the reader: the host would hold dismissed what the reader shows live, for good. It would also keep holding judgements the maintainer made without saying why.
  - Gain: no re-dismissals.
- **The 14.** Each holds by the regions its stored sighting gives, with nothing to redo, when its lifecycle stored the sighting and the severity it was dismissed with. One that stored neither holds nowhere, as one with no kind does; the stores alone say how many, so the coordinator counts them on the host.

The rule bites only when something reads the dismissal again: a review of that changeset, or a stored round read by `RecordedRound`. Nothing rewrites a stored lifecycle in place. `melian findings` shows such a finding as dismissed until the next review of its changeset reopens it. Nearly all 516 belong to pull requests that have merged, which no one reviews again, so the cost lands on the few open ones.

## With a host review that reads the reader's answer

[The decision for issue #805](https://github.com/melian-agent/melian/pull/857) makes a host review with `--records` take the reader's answer as its verdict, and a finding dismissed only in the local store still counts against that answer. This decision does not contradict it, because the two narrow different things:
- [Issue #805](https://github.com/melian-agent/melian/issues/805) says where a dismissal must live to count against a shared answer: in the shared records the reader reads.
- This decision says when a dismissal holds at all: only while the code it cites is untouched.

Neither rule makes a dismissal hold that the other refuses. The readers can still differ in the ways named above, until the second issue lands and after a revert.

## What changes in stored shapes and keys

Nothing:
- No stored shape gains a field or a version.
- No key changes.

The rule changes when the dismissal identity in [the identity guideline](../guidelines/identity.md) decides that a dismissal applies, so that row's text changes, and no new row is owed.

## Tests

- **Regions.**
  - A dismissal holds when a cited file changes outside its regions, and ends when a change touches a region, sits on its edge, moves it, or renames its file.
  - A base-side region ends on a merge of `main` that edits it.
  - A mitigating file ends it on any change.
  - A deleted file and a file marked `-diff` each keep it while their tree entry is unchanged, and end it when the entry changes.
  - A symlink ends it whether or not its entry changes, and so does a link whose target file changed; at the dismissal's own commit it holds.
- **Containment.**
  - A lens that drops an evidence location, or narrows one, on untouched code, keeps the dismissal.
  - A lens that widens a span by a line on each side ends it.
  - A sighting of lines 5 to 20 ends a dismissal of 10 to 12.
  - A sighting that spans two of the dismissal's regions, and the gap between them, ends it.
  - A sighting region that widens into a changed line ends it, and so does one in a file the dismissal never named.
- **`recordRevision`.** A review that attaches to an existing lens task makes its revision newest as it starts. A review that started earlier and finishes after a newer one leaves the newer revision newest, ends not reviewed, and reopens nothing.
- **`#rests`.** A second lens sighting the finding with a new file keeps the reader from applying the dismissal.
- **The lifecycle.**
  - A dismissal with no kind reopens.
  - A failed read, or a git that cannot be started, ends the review not reviewed, with the lifecycle unchanged.
  - A sighting of a producer the review did not select reopens nothing by its regions, and reopens the dismissal when its trigger differs.
- **`melian dismiss`** refuses an older revision and takes the newest, and a newest revision with no verdict leaves nothing to dismiss. On a store that lists no revision it dismisses; on one that lists others but not the revision, it refuses and says why.
- **Inheritance.** A root passes nothing on when a region of it is touched, or when the restatement cites a region outside the root's.
- **`RecordedRound`.**
  - A version 1 record holds nowhere.
  - A version 2 record holds while each sighting since cites regions inside its own. It ends when one cites lines past them, or a file or side it never named.

## Why

One rule decides whether a dismissal applies, so the host readers agree with each other now, and with the coverage reader once the second issue lands. The rule follows R3 at the grain the maintainer chose: a dismissal answered the lines it cited, and only those lines.

## What this gives up

- The 516 dismissals with no kind show again at the next review of their changesets.
- A restatement no longer inherits after a push that touches any region its root cites.
- A restatement can cover lines the maintainer never saw: one that cites lines 7 to 8 inherits a dismissal of line 8. A later sighting of the dismissed finding itself cannot. [issue #885](https://github.com/melian-agent/melian/issues/885) asks how Melian should identify a finding, the question behind both rules.
- An edit beside a cited region, on the line next to it, ends the dismissal, since `LineMap` counts an adjacent line as touching.
- A rename, a move or a file git cannot diff ends every dismissal that cites it.
- The maintainer cannot dismiss on an older revision's verdict once a newer one is under review.
- A late review of an old head, one that finishes after a review of a newer head started, gives no verdict, and is run again if one is wanted.
- A stale review's lens reports can still reopen a newer revision's dismissal before its reopen commit refuses it. R1's lens reports F after R2's review finished and F was dismissed there, and F's trigger at R1 differs from the one R2's dismissal accepted. `upsertFinding` reopens F, and R1 then ends not reviewed without undoing it. This fails toward blocking: F shows live until it is dismissed again. [Issue #883](https://github.com/melian-agent/melian/issues/883) fixes it.
- The stale-review fence compares only the newest revision, so a third review can make a stale review current again. It is a named limit, by the maintainer's ruling "807 name stale verdict" of 2026-12-21, in the coordinator's session. A review of R1 waits in its adjudication, a review of R2 starts, and the maintainer dismisses F on R2's verdict. A second review of R1 then starts, which makes R1 the newest revision again. The first review's adjudication then records a verdict that reads F's dismissal untested against R1's code. The second review's reopen commit tests that dismissal at R1. If it reopens F, it raises R1's findings version, so its adjudication runs afresh and its verdict replaces the stale one. If it reopens nothing, the dismissal holds at R1 and the stale verdict agrees. If the second review dies before it records, the stale verdict stands until someone reviews R1 again. A fence on a count of review starts would close this, in [issue #883](https://github.com/melian-agent/melian/issues/883).
- A comparison refuses a verdict while a review of its revision is under way, a verdict stored before decisions were recorded included. A crashed review leaves its index entry, so such a verdict cannot be compared until someone reviews the revision again, as the refusal says.
- Until the second issue lands, the reader applies a dismissal whose sighting cites other lines of an unchanged cited file, which the host reopens.
- After a revert, the host shows a finding live until it is dismissed again, while the reader applies the dismissal again.
- A dismissal reopens when a lens cites a wider span, and the maintainer dismisses it again. Lenses cite wider or narrower spans of the same code from run to run. A dismissal of lines 10 to 12 shows again when a later sighting cites lines 5 to 20, or 9 to 13, of untouched code. Overlap would have kept it, at the cost of covering lines the maintainer never saw; the builder and the coordinator recommended overlap, and the maintainer chose containment.
- A finding that two producers report with different spans whose snippets normalise alike cannot stay dismissed when the winner's span is the narrower one. A wider winner covers the narrower span. One producer cites `foo();` on line 1, and another cites lines 1 to 2, where line 2 is blank. Both share one ID, and the dismissal freezes the winner's line 1 alone. Each review then reopens the finding when the other producer's lines 1 to 2 fall outside it, so if the finding blocks, only a fix clears it. It is a named limit, by the maintainer's ruling "807 sticky reopen named" of 2026-12-21, in the coordinator's session, as [recorded on the pull request](https://github.com/melian-agent/melian/pull/858#issuecomment-7901942671). [Issue #885](https://github.com/melian-agent/melian/issues/885) owns it: he would solve it by solving how Melian makes finding IDs.
- A change that alters what the cited lines mean without touching them keeps the dismissal. A finding on `a.ts` line 20 that cites only that line keeps its dismissal when a push changes line 8, which sets a value line 20 uses. That is the cost of cited lines, and no worse than today's trigger rule.
- Until the second issue lands, the coverage reader is stricter than the host. A review with `--records`, which takes the reader's answer once [issue #805](https://github.com/melian-agent/melian/issues/805) lands, can show live a finding the host holds dismissed: one whose cited file changed outside the dismissed regions.
