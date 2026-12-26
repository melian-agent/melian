# A change merges its base first where it starts from rules the base never held

For [issue #932](https://github.com/melian-agent/melian/issues/932), by the maintainer's ruling of 2026-12-27, his time, "932 merge main first". It replaces the plan posted there, which stored a commit in three tasks.

- `BaseLine` in core reads the base branch's own commits behind a change, and says which files none of them held as the merge base does.
- `JudgingFiles` in the pipeline picks the files from the code that reads them. `melian review` and `reviewChangeset` both ask it first.
- A `melian round` comment and its status name the commit to merge.
- The probe settings and writer trust of a checked-out range, and the configuration `melian mutants list` reads, come from the commit the named base is at.

One test of an earlier decision changed its answer: a three-dot range's `probe.tools` now come from the named base, where they came from the merge base.

A fault the tests caught before the first commit: the standards reader also looks up each changed file, to learn whether it is a folder. Counted as a read, that would have stopped any change to a file the earlier branch had edited.

`biome.json` lists the files that may read the merge base. `mutation-enumeration.ts` leaves it, since it no longer does; a test of that rule asks for this.

[2026-12-26-merge-the-base-first-mutants.json](2026-12-26-merge-the-base-first-mutants.json) names each mutant of the files that guard trust: 191, each run alone against its named test. 190 are killed and one is equivalent. The first run killed 172 of 189. What it missed was code that could be simpler, git failing part-way, and a file swapped for a link that holds the same text.
