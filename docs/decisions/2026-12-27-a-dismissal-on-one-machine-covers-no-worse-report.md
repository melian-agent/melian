# A dismissal kept on one machine covers no worse report

Amends: [a dismissal covers no worse report](2026-12-26-a-dismissal-covers-no-worse-report.md), a dismissal kept on one machine
Amends: [a dismissal holds while the code it cites is untouched](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md), when a later sighting ends it

Status: [issue #950](https://github.com/melian-agent/melian/issues/950) carries out the maintainer's ruling "942 louder asks again", of 27 December 2026 (his time), given in the coordinator's session. It was not about where a dismissal is kept. It keeps promises 4, 13 and 20 of [what Melian promises](../promises.md).

## Problem

A dismissal lives in the records every machine shares, or only in the storage of the machine that made it. A shared one no longer closes a worse report. One kept on a single machine still did. Example: I dismiss a P2 on line 8 here. A later review here reports the same finding as a P0. The old dismissal closed it, the review passed, and `melian publish` posted that.

## Choice

**A later report more severe than the dismissed finding opens it again**, in the commit where a review already tests each dismissal against the code it cites. A person can then dismiss the worse one as well.

`Finding.worseThan` compares them, as it does for a shared dismissal. The exception for planted text moves into it, so both places follow one rule.

**The severity compared is the one the dismissed finding was reported at.** This machine keeps the finding as the person was shown it, with the reports of every lens at that revision merged. So where two lenses reported it, the more severe counts, even one the verifier refuted. A shared dismissal tests each report it names alone, and can ask again where this one does not. Testing one alone here would open a dismissal again on the reports the person had just answered.

A dismissal stored before Melian kept the finding with it has nothing to compare. It already ends the first time a later review reports the finding, so nothing changes there.
