# Two trust reviewers, measured

For [issue #497](https://github.com/melian-agent/melian/issues/497), by [the decision](../decisions/2027-01-02-two-trust-reviewers-stay.md).

The plan was to drop the trust reviewer that only reads, now that the other reads too. The shared records already held both, side by side, on 273 rounds, so most of the measurement cost nothing.

The reading reviewer had named 78 things the other never did. A fresh reviewer judged each against the code: 18 were real and fully named by nobody else. That passed the line the builder had set before looking, three, so the setting did not change.

The builder's first count was 11. It took any two findings within 12 lines of each other as the same defect, and seven of the 18 were not. Lines near each other are no match.
