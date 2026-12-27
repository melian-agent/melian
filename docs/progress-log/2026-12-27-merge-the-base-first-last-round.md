# The round on the batch round's fixes

For [pull request #956](https://github.com/melian-agent/melian/pull/956). The round read 2b9988236...ded388152. It did not block, and left seven findings to acknowledge. Each test below was written first.

- 3beabe8014fb4f3a and 472a9ab812ca67b6: the rule asked for the policy of every changed file at once, and each folder started git. A wide history could run the machine out of processes. It now asks one file at a time, and only of folders where the base branch has a `melian.yaml`. The test counted 192 git commands before, and fewer than 60 after.
- 818be01776f9adb5: a name that is not UTF-8 was shown as another file could be named, and a team's list could not match it. It now counts whatever the list says, and is quoted as git quotes it.
- 061138d06f51dbe2: nothing tested that a policy that cannot be read stops the review. One test does.
- 1c5a8f06b46f2e6c, dfdd58f0414f618b and 13b863d455142be8: the tests of a team's list used one literal name in one root policy. They now use globs with an exclusion, a folder's own policy, and a base branch whose policy differs from the merge base's.

The advisory fc13f5e836b9269a is the first of these. 3915be76c09a7c7d warns of a nested loop, which is one file at a time by design.

[2026-12-27-merge-the-base-first-last-round-mutants.json](2026-12-27-merge-the-base-first-last-round-mutants.json) names the 22 mutants of the lines this pass changed: 21 killed, each run alone against its named test, and 1 equivalent.
