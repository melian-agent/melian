# What one finding may hold, and when a second report may lower it

Amends: [Melian refuses a change whose file paths it cannot name safely](2026-12-11-refuse-paths-melian-cannot-name.md), which paths it refuses
Amends: [Lens budgets](2026-10-04-lens-budgets.md), which reports count as corrections, and the most findings a lens may report

Status: active. The coordinator agreed both choices on 2026-12-25, [recorded on issue #635](https://github.com/melian-agent/melian/issues/635#issuecomment-8057432341), as choices of approach and not rulings. It closes [issue #635](https://github.com/melian-agent/melian/issues/635), [issue #564](https://github.com/melian-agent/melian/issues/564), [issue #642](https://github.com/melian-agent/melian/issues/642) and [issue #676](https://github.com/melian-agent/melian/issues/676).

## The problem

The record store takes at most 4 MiB a record, and a lens run's record holds every finding the lens reported. Nothing bounded a finding. A lens could write a megabyte of explanation. A head could add a file at a path of 200,000 bytes, which one finding held up to 25 times. The review then stored its verdict, failed when it exported the record, and read not reviewed for a reason that named neither cause.

This is about an honest review and a refusal a writer can act on. A head that stops its own review stops only its own merge, so the failure was closed and stays closed.

## The bounds

| What | Most | Past it |
|---|---|---|
| The text a lens writes in one finding, as stored, its headline counted twice | 16 KiB, `maxFindingTextBytes` | `report_finding` refuses, by sizes and field names |
| A stored snippet, as JSON | 2 KiB, `maxSnippetBytes` | cut, with its marker, as before |
| The path of a file a change names, as JSON | 512 bytes, `maxPathBytes` | the change is refused before any check, by the path's length |
| The path of an unchanged file a finding cites, as JSON | 512 bytes | `report_finding` refuses |
| The findings a lens may report | 64, `lensLimits.maxFindings` | the lens file fails to load |
| A verdict's reason, correction and lowering, as stored | 16 KiB, `maxVerdictTextBytes` | `report_verdict` refuses |

**Where the numbers come from.** The 8,776 findings on `melian/state` on 2026-12-25 held at most 4,850 bytes of a lens's text each, and paths of at most 88 bytes. No lens reported more than 39. The 4,368 verdicts held at most 2,590 bytes. The text bound was first proposed at 32 KiB, and 64 such findings with every snippet and path at its most do not fit.

**The worst case fits.** A test builds 64 findings, each at every bound at once, with the tree entries of the 11 files each one cites. It runs for paths of five kinds of character, since a URI and JSON each lengthen different ones. The largest record, for paths a URI writes in three times their bytes, takes 4,123,343 of 4,194,304 bytes.

**A refusal quotes nothing and costs no finding.** It gives sizes and field names, never the text or the path, since either can be the head's. The lens reports again, shorter, under the same ID, for an ID holds none of a lens's text. The run's note counts the reports refused for their size.

**Snippets and paths are measured as the store writes them.** A path counted in UTF-8 let 512 quotes through, which JSON writes in 1,024 bytes, and 64 findings on such paths took 5,192,133 bytes. The first reviews of [pull request #912](https://github.com/melian-agent/melian/pull/912) found it. JSON writes a quote or a tab in two bytes and a control character in six, so 2 KiB of UTF-8 could take 12 KiB. A finding's ID and its trigger's hash still come from the whole snippet. A snippet an older Melian cut still reads as cut.

**Half of a character is stored as the replacement character.** A model can write a lone surrogate, which no record holds, so the review once failed as it exported one. `defineTool` in `packages/pipeline/src/harness.ts` mends every argument as a tool runs, so no tool and no field can be missed, and a call replayed after a crash is mended too. The walkthrough's tool then cuts its text to length, and mends each cut, which can end inside a character. It is mended and not refused, so a finding is never lost to it.

## A second report of one finding

A finding's ID comes from its lens, rule and place, so one ID cannot tell a correction from a second defect on the same code. The later report used to replace the earlier. A P1 shell injection could give way to a P3 missing test on the same line, and the P1 was gone.

A report at a lower severity than the finding the lens already holds is now refused, with what the lens reported before. If it corrects that finding, the lens reports again with `corrects: true`. If it is another defect, the lens reports it at different lines. The run's note then says "corrected finding <ID> down from P1 to P2", with the highest severity the finding had. A report at an equal or higher severity still replaces, and the lens is told so, since nothing worse is lost.

**Not both claims under one finding.** That would change the findings document and what a verdict shows, and a real correction would leave the wrong claim standing.

**A refused report still counts as a correction**, of which a lens has three for each finding. Each report reads the code it cites, so an uncounted one would be a way to read on without a limit.

**A report that answers an attack counts as none.** A plan can hold five attacks on one defect, and the prober answers each with the same finding. Those five answers used up its corrections, and a mistake it then saw stayed. The lens document now marks them.

**A replay never undoes a later report.** Two reports of one finding can both be pending. The older commits, the newer commits and settles, and a crash loses only the older one's result. Its replay wrote over the newer one. It now finds its own task in the finding's list, and leaves the newer one standing. It answers what the first run answered: recorded, or refused. For a refused one the document keeps, under `unsaid`, the severity and the text of the finding it met. A replay that judged the report again could tell a lens to correct a finding it had not lowered, and so undo the newer report.

## Limits this leaves

- **A probing level can hold a finding twice**, once from its planner and once from its prober, so its worst case is double.
- **A lens's record also lists every file it was shown.** A change of thousands of files takes room no bound here covers. Either way the export refuses the record by its size.
- **The shared record does not say that a finding was lowered.** The host's record and the round's output do. [Issue #791](https://github.com/melian-agent/melian/issues/791) already adds to the shared lens record's next version, and holds this field.
- **A review an earlier Melian stored of a change with a longer path can no longer be opened.** `melian findings` and `melian dismiss` resolve the change first, and are refused as the review would be. The longest path measured was 88 bytes.
- **A lens can say it corrects a finding when it does not.** The note then names the finding and both severities, for the person who reads the round.

Every lens and every verification is asked again once after the upgrade, since both bounds are in their keys.
