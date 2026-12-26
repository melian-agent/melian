# Issue 880, third fix pass: the documents say what the code does

For [issue #880](https://github.com/melian-agent/melian/issues/880) on [pull request #933](https://github.com/melian-agent/melian/pull/933), after a review of the second fix pass's range, `b1b20d802...45e4b165e`. It found no fault in the code, and this pass changes none.

- **The record store's guideline,** and the decision on its owners' names, now say that a zombie counts as gone.
- **`usage`'s comment** says that it counts each link of a file.
- **The first pass's log** is back as that pass wrote it. The second pass had edited it, and an entry is never edited.

## The first pass's failing runs

That log says three rules had no failing run to show. That was wrong. Each was run again with the old code put back, and failed for the reported reason:

- A zombie's folder stayed: `expected [ Array(1) ] to deeply equal []`.
- A dead run's half-made copy stayed beside the kept result: `expected [ …(2) ] to deeply equal [ StringMatching /^[0-9a-f]+$/ ]`.
- Each small folder had a random name: `expected 'melian-docker-cSaajW' to match …` for Docker's, and no name that matched for npm's.

## One finding refuted

The review said no test holds the check that a folder belongs to this user. Its own verifier refuted that. `workspace-sweep.test.ts`, "leaves a folder another user owns", gives Melian another user's number, and fails without the check.
