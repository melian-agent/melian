# EVAL-2. External findings match by site, and a reviewer is named only on a trace

An external finding is one another reviewer made. It matches a Melian finding at that finding's location, or at any `cause` location at the head, "within three lines".

Three cases are not matched by site alone:

- a thread first written on an earlier head waits for a match by hand;
- a finding near two Melian findings is ambiguous until someone picks;
- one reviewer's two findings at one place stay two.

An external finding's ID comes from its source reference alone, never from the reviewer's name. The GitHub importer records a reviewer only when that login wrote a review or a review thread on the pull request. One that reviewed and said nothing still counts.

Why: Diff reviewers point at the cause, not the affected line. `coderabbitai[bot]` was once counted on a repository without it, so every valid defect became a CodeRabbit miss.

Decided: not recorded

Serves: [promise 18](../promises.md).
