# Advice leaves no debt when a file it cites changes

Amends: [the decision that a fixed finding's file stays owed](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), a finding that was only ever advice

Status: the coordinator decided on 2026-12-25, [on issue #901](https://github.com/melian-agent/melian/issues/901#issuecomment-8055567519). It follows from the maintainer's ruling of 2026-12-24, "901 quick stays advice", and is not part of its words. It is not a ruling.

## Problem

A lens at a level no verifier follows reports a finding in `a.ts` that cites `lib/x.ts`. The finding [stays advice](2026-12-25-a-quick-report-stays-advice.md), and nobody has to act on it. Then `lib/x.ts` changes. The decision of 2026-12-20 keeps `a.ts` owed until the lens sights the finding again, and makes no exception. A later round would then run the lens again over a finding nobody had to answer.

## Decision

Such a finding leaves no debt. A debt makes sure that a finding somebody had to answer is really fixed, and nobody had to answer this one.

- **A change to `a.ts` itself still owes it**, for its new content, whatever the finding was.
- **An injection attempt keeps its debt.** A floor holds one at `acknowledge` though no verifier judged it, so somebody has to answer it. No other floor lifts a finding nobody judged above advice. While the report stands, no verifier is asked about it. The same attempt reported again as advice ends that debt, since one stands in the other's place, but never the debt of a deeper report.
- **A finding whose lens now asks a verifier keeps its debt.** The setting in the present policy decides, as it does for whether the finding is advice at all.

## Cost

After `lib/x.ts` changes, the advice in `a.ts` can disappear without anyone looking at it again.
