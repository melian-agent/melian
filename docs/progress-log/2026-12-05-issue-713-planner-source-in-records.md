# Issue 713, first pull request: shared records take a probing planner's source

Builder agent: the first of [issue #713](https://github.com/melian-agent/melian/issues/713)'s two pull requests. Shared records now accept the source a probing run's planner will report under, `lens.<name>` at `<version>@<level>@planner`. Nothing writes that source yet: the second pull request does. The coordinator chose the shape on 2026-12-05 as a matter of approach, with five additions, and [the decision](../decisions-archive/2026-12-05-shared-records-take-a-probing-planners-source.md) records it for the maintainer.

- `sourceVersion` in `packages/core/src/record-payloads.ts` takes an optional third segment, `planner`, after a level. Every lens source a record names passes through it: a verification's claim, an account's producer and a dismissal's sighting.
- A lens record's sightings may name the run's planner only when the record says the run probes, `probe: true`.
- `packages/pipeline/test/fixtures/probing-records-main/` holds the records main wrote at `6b35bc527` for a probing round, captured with that commit's own code. The reopen test reads each of them, stands their round, and takes a planner's sighting beside the prober's in that run's record.
- The identity guideline's `lensSource` row now says everything the key decides, as the attacking review listed it.

Before the change, the five new tests that take a planner's source failed on `6b35bc527`'s code, and the refusals they hold beside it passed. After it, all of them passed.

## Mutants

`packages/core/src/record-payloads.ts` guards durability: it decides which stored records a reader accepts. It is the only file in this change that does. `melian mutants list 6b35bc527...1ee709893 --claims-in packages/core/src/record-payloads.ts --json --all` listed 27 mutants: 20 generated and 7 ignored string literals. [The inventory](2026-12-05-issue-713-planner-source-mutants.json) carries each claim.

Each of the 20 ran by hand at `1ee709893` against its named test alone. Each named test collected one test and passed unmutated, then failed mutated. All 20 were killed, and none is equivalent. Four sit on the level check, line 131, which this change did not write but did move.
