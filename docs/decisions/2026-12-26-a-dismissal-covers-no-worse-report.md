# A dismissal covers no worse report

Amends: [a dismissal names the reports it answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md), which standing reports of the finding it closes
Amends: [the coverage reader ends a dismissal by the lines it cites](2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md), the same

Status: the maintainer ruled "942 louder asks again" on 27 December 2026 (his time), in the coordinator's session, as [issue #949](https://github.com/melian-agent/melian/issues/949) records. It keeps promises 4 and 13 of [what Melian promises](../promises.md).

## Problem

A dismissal closes any later report of the finding on the lines the person read. Example: someone dismisses a P3 on line 5 as harmless. A later review reports the same finding on that line as a P0, and describes another failure. The old dismissal closed that too, and the status went green. [An attack for issue #942](https://github.com/melian-agent/melian/issues/942#issuecomment-8089507037) found it.

## Choice

**A dismissal does not close a report more severe than the one that answers it.** That one is the report it names whose lines the later report is on. An equal or milder one stays closed. A person can dismiss the worse one as well, and that dismissal then closes both.

Each report a dismissal names is tested alone, as for its lines. So a severe report on other lines, or one that had already fallen, does not raise what a minor one answers. [The first reviews](https://github.com/melian-agent/melian/pull/951#issuecomment-8099305004) found the first build comparing with the most severe report named, wherever it was.

**Planted text is the one exception.** Every report of it waits for a false alarm whatever its severity, and a false alarm says the text was never planted. Without the exception, a worse report in a review cut off before its round could never be answered, since no dismissal can name it. It covers a report only when every claim in it is planted text. One merged with a claim of another rule, whichever of the two speaks, asks again. The exception is the builder's choice, which the coordinator agreed on 26 December 2026. It is not part of the ruling.

Severity is compared as each lens reported it, before any verifier lowered it, on both sides. [The rule for a restated finding](2026-11-08-dismissal-carries-to-restatement.md) has a like fence, for the same reason: the person has not answered the question the worse report asks. `Finding.worseThan` makes the comparison here. The restated finding's rule keeps its own, since it compares with the severity the verdict showed.

Comparing what the team's settings ask for was the other way. It would ask again a little less often. But the answer would then change with the settings, and the coverage reader does not hold them.

## What this gives up

- **A person is sometimes asked again when a lens only changed its mind.** On 26 December 2026, 517 findings on `melian/state` had been reported by more than one run, and 36 came back with another severity: 27 as P1 and P2, 9 as P2 and P3. Only one that comes back worse than the dismissed one asks again.
- **A problem first reported as critical and shown as minor** lets a later critical report be closed. The maintainer was told of this limit.
- **A dismissal kept on one machine** still closes a worse report there. [Issue #950](https://github.com/melian-agent/melian/issues/950) follows, with the same comparison.
