# The first reviews of a later round's new lines

For [issue #983](https://github.com/melian-agent/melian/issues/983), in [pull request #994](https://github.com/melian-agent/melian/pull/994). Four reviews read head 634061227. None found a changed line that counts as read unread. The review of record tried that with probes.

- **Prompt size.** The code quoted around each group of new lines had a limit of its own, so five earlier versions could carry five times a full read's. One limit now holds the whole prompt, in `EnclosingFunctions.joined`. Files that came in with a merge of `main` no longer use up the limits on files and lines.
- **What was shown.** The count of files shown as new lines came from what was offered, and was lost when the review then failed. It now comes from what each lens read, and a failed review carries it. A file whose new lines were read in part is recorded with the version they start from.
- **A miss on a new line** read as "never shown". Its lines now join the stage's `read`.
- **A read that its budget stopped** counts even when a later read of new lines rests on it.
- **The plan's version** in the design document was one behind.

A later round asked for five more tests: a limit on functions named through the joined prompt, the count after every model or the verifier fails, a file two reviewers read, and several new lines in the telemetry. Each fails on the mutant that round named.

Each fix had a test that failed first. The binary-file guard, the lens document's version and a part-read export through a whole review gained tests too.

[The inventory](2027-01-02-issue-983-first-reviews-mutants.json) covers these commits. Each claimed mutant was killed by one named test at 3b3360973. Two that first survived, for a planned level that never ran, were already caught by the triage tests. A filter that no test could tell from its absence was removed.
