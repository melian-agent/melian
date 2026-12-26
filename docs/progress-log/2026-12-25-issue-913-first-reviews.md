# Issue 913's first reviews, and their fixes

For [issue #913](https://github.com/melian-agent/melian/issues/913). [Pull request #931](https://github.com/melian-agent/melian/pull/931)'s first head, 19670273c, had three reviews: the workflow round, a round from its own build, and the review of record. None blocked. Codex's adversarial review did not run. The maintainer ruled on 2026-12-25, in the coordinator's session, "Codex waived for all", until its usage limit lifts.

- Findings 59837ececbce3000, efb2a51053d36e40, ce5351fbe742500f and 3881544dc531b0ba: a command read the base branch several times, so a branch that moved meanwhile could give trust from one commit and policy from another. `Changeset.resolve` now keeps the commit it read, and every use takes that one.
- Findings b828a88ab22e8a58 and 6b703d32529e219d, and the review of record's R2: git reads a tag before a branch of the same name, so a pushed tag could choose the policy. `Changeset.resolve` now refuses a name git calls ambiguous, on either side of a range, with git's warning forced on and in English.
- Findings 697a9db6ba75e461, a88afcb06607acb8 and da67b2a46ce4736d: the decision said a range that names a commit's hash reads what it read before. It does not, for three dots. Corrected.
- Findings 8ecf8ccbc0ee73bc, 96581089d52f8c91 and eaf04b4b46737ba9, and R1: some reads still use the merge base. The decision lists each. [Issue #932](https://github.com/melian-agent/melian/issues/932) carries Enola's.
- Findings 9578a01618cf662f and 16f9ffced667f25b: the decision overrides a sentence in each of two older ones. It now amends them.
- R3: a plan for a range goes stale when its base branch moves. The decision says so.
- Finding d035defb0140a958: the last assertion of the test on a base that is gone passed whatever the code did. It is gone.
- Finding dfbede941fa38fa1 is answered apart from this pull request.

Before the fix, the tests of the two code defects failed: each second read gave the newer commit, and a review passed with a tag named `main` in place. Six more tests came with the fixes.

[2026-12-25-issue-913-first-reviews-mutants.json](2026-12-25-issue-913-first-reviews-mutants.json) covers the fixes with claims in `commands.ts` and `changeset.ts`: 11 mutants, all killed, each run alone against its named test. Three survived at first, and two tests were added or tightened for them. A fourth needed only its own existing test named.
