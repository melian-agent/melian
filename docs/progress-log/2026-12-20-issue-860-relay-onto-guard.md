# [Issue #860](https://github.com/melian-agent/melian/issues/860): the relay checks the tip it writes onto

[Issue #860](https://github.com/melian-agent/melian/issues/860), on [pull request #871](https://github.com/melian-agent/melian/pull/871).

The decision has the relay check a skip's basis against "the melian/state tip it writes onto". It checked the tip it read before `add`, so a record of the changeset landing in between slipped past. The coordinator chose to close that in `GitRecordStore.add` on 2026-12-20.

`GitRecordStore.add` takes an optional `onto`: a changeset and a check of the IDs of its records at each tip the commit would land on. A failed check writes nothing and fails with the new `ontoRefused` code; a lost race checks the new tip again. `add` knows nothing of coverage. The relay passes `onto` only for a batch whose round skips a lens as covered, so any other batch makes no extra read, and it reports a refusal as a change since the round's basis that a new round fixes.

Failing test first: `refuses a skip when a record of the changeset lands between the relay's read and its add` relayed all six records at b291747, and refuses with nothing landed after. The retry path, a disposed changeset, and a stray file in the checked folder each have a test in `packages/state-git/test/onto.test.ts`.

Hand mutants, run against their named tests: seven in `git-record-store.ts` and `relay.ts`, all killed after the stray-file test was added. One survivor, the disposed branch, was redundant, since a disposed changeset holds no records at the tip, and the code drops it.
