# LENS-8. Lens budgets, and a budget's end counts with a note

**The budgets.** Every findings budget is 50. In `.melian/lenses/`:

| Level | Tokens | Tool calls |
|---|---|---|
| `careful` and `deep` | 3,000,000 | 90 |
| `quick` | 1,000,000 | 30 |
| `design` | 10,000,000 | 600 |

A repository's own lens file sets its budgets. Melian's are committed on `main`. No round rewrites a lens file, or routes a tier or lens in `melian.local.yaml`. `budget.tokens` counts input plus output. Cache writes count as input, and cache reads are left out. `budget.tools` counts every call, `report_finding` included.

**Stopped short.** A lens that reaches its findings, tools or tokens budget still records `ran`. The record says `budgetEnded` or `capped`, with a "stopped short" note that names what it did not reach. It is capped when a report was refused or the count equals the budget. Today its findings count, and the review stays reviewed. The status description ends "; N lenses stopped short".

**A file nobody read (decided, not built, [issue #919](https://github.com/melian-agent/melian/issues/919)).** A changed file that a lens was meant to read and did not is to make the review not reviewed, in every kind of review. The review names the lens and the files, and says how to finish. A lens that read every file it was meant to, and then reached its limit on findings, counts, with a note, in a full and an owed-only round alike. Today an owed-only round counts such a run for nothing ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)).

**Ended.** A lens records `ended`, and the review reads not reviewed, when standards were left out, when its prober left a failed probe unanswered, or when it left an attack open with budget unspent.

A run that stopped short or ended is never reused (`runStands`).

**One finding's size.** One finding holds at most 16 KiB of a lens's text, a 2 KiB snippet, and paths of 512 bytes each, all measured as the store writes them. A verdict's text holds at most 16 KiB. A lens may report at most 64 findings, and a lens file that asks for more does not load.

- Past the text bound, or for a long path of an unchanged file it cites, the report is refused. The refusal gives sizes and field names, quotes nothing, and costs no finding.
- A longer snippet is cut with a marker.
- A changed file with a longer path refuses the whole change ([TRUST-12](2026-12-26-a-change-with-a-path-melian-cannot-name-safely-is-not-reviewed.md)).

**A second report of one ID.** At a lower severity it is refused, unless it says `corrects: true`. A refused one still counts as a correction. One that answers an attack does not. Replaying a report after a crash never undoes a later one.

Why: One capped lens voided every sibling's findings.

Decided: maintainer, all (cs): token budgets 2026-11-18; quick 30 calls 2026-11-20 ([issue #595](https://github.com/melian-agent/melian/issues/595)); budget ends 2026-11-28 and 2026-11-29 ([issue #656](https://github.com/melian-agent/melian/issues/656)), never reused 2026-11-30; that the design lens's tool budget rises 2026-11-13; its 600 calls 2026-12-26, on the coordinator's proposal of 2026-11-20; a file not read 2026-12-26, which narrows the ruling of 2026-11-29. Finding bounds coordinator 2026-12-25. Rest builder or not recorded

Serves: [promise 13](../promises.md).
