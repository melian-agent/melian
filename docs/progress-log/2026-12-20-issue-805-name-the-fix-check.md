# Issue #805: name the fix check in the owed-only decision

The fix-check builder read the one-rule commit against pull request #868 and found three places in [the decision](../decisions-archive/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md) that described the check wrongly. This pass, relayed by the coordinator, makes them name #868 instead:

- A standing probing sighting is also closed by a confirmed check whose probe was planned against that sighting's own text. Its claim names the checking record through `checks`, which verification payload version 6 holds, and a test row covers it.
- "A later check of a fix" now points at #868's two lists of handed entries, its `checked` entries and the verifier's confirmation through `checks`, instead of the earlier one-list plan.
- Pull request #847 shipped no payoff by a revert. The section now says so and links the fixed-finding decision.
