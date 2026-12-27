# A dismissal kept on one machine covers no worse report

Amends: [a dismissal covers no worse report](2026-12-26-a-dismissal-covers-no-worse-report.md), a dismissal kept on one machine
Amends: [a dismissal holds while the code it cites is untouched](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md), when a later sighting ends it

Status: [issue #950](https://github.com/melian-agent/melian/issues/950) carries out the maintainer's ruling "942 louder asks again", of 27 December 2026 (his time), given in the coordinator's session. It was not about where a dismissal is kept. It keeps promises 4, 13 and 20 of [what Melian promises](../promises.md).

## Problem

A dismissal lives in the records every machine shares, or only in the storage of the machine that made it. A shared one no longer closes a worse report. One kept on a single machine still did. Example: I dismiss a P2 on line 8 here. A later review here reports the same finding as a P0. The old dismissal closed it, the review passed, and `melian publish` posted that.

## Choice

**A later report more severe than the dismissed finding opens it again**, in the commit where a review already tests each dismissal against the code it cites. A person can then dismiss the worse one as well.

`Finding.worseThan` compares them, as it does for a shared dismissal.

**The severity compared is the worst reported among the reports that stood when the finding was dismissed.** This machine keeps the finding as the person was shown it, with the reports of every lens at that revision merged. A report the verifier had refuted was never put to the person, so it does not count, unless the trust floor protects it. A refuted report from `lens.trust-boundary`, say, still waits for a person, so the one who dismissed the finding answered it. Example: one lens reports a P2, another the same finding as a P0, and the verifier refutes the P0. The person dismisses the P2. If the P0 comes back, they are asked. Both Melian rounds of [pull request #960](https://github.com/melian-agent/melian/pull/960) found the first build closing it.

A review of the same revision again meets the refuted report again. It opens nothing while its refutation stands there, but for one the trust floor protects. `closedByName` in `recorded-round.ts` counts refuted reports by the same rule for a shared dismissal.

**Planted text has no exception here.** A shared dismissal has one, since no shared dismissal can name a worse report from a review cut off before its round. On one machine a person can always dismiss the worse one, so severity decides as for any finding. The review of record found that the exception also let a `wont-fix` close a worse report.

## What this gives up

The maintainer read the first two of these on 28 December 2026 (his time), [as the coordinator recorded](https://github.com/melian-agent/melian/pull/960#issuecomment-8126498387).

- **At a new revision a worse report opens the finding before the verifier judges it.** Where the verifier refutes it again and the milder report stands, the person is asked about the milder one again. Judging it first would mean verifying what a person has already dismissed, on every push. It errs towards asking, and it is rare. On 27 December 2026 `melian/state` held 4,788 findings at a revision, and 16 of them had been reported there at more than one severity, refuted or not.
- **A dismissal stored before this change** keeps the severity its merged reports gave it, refuted ones included. So one of those can still close a worse report the verifier had refuted when it was made. Before this change every such dismissal closed every worse report.
- **A dismissal kept in both places** can be asked about again here while the shared records still hold it, where worse planted text is reported. That is the safe way to differ.

A dismissal stored before Melian kept the finding with it has nothing to compare. It already ends the first time a later review reports the finding, so nothing changes there.
