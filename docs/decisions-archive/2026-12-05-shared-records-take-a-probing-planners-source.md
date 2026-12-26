# Shared records take a probing planner's source

Amends: [Restore the triage clauses that partial supersessions retired](2026-11-08-restore-triage-clauses.md), "Its findings' `source.version` is `<version>@<level>`", for a probing run's planner, whose findings' version is `<version>@<level>@planner`
Amends: [A probing planner reports what it reads](2026-12-04-a-probing-planner-reports-what-it-reads.md), item 3's "The planner and the prober share one source"
Amends: [A shared record's classed fields refuse free text when it is read](2026-11-17-shared-record-classes-checked-on-read.md), "A lens finding's source is that version, `@`, and a scrutiny level, or the version alone", for a probing run's planner, whose source may also end `@planner` after the level

Choice: a probing run's planner reports under a source of its own, `lens.<name>` at `<version>@<level>@planner`. A shared record accepts that source from this change on. The record checks in `packages/core/src/record-payloads.ts` accept it, the readers of a recorded round read it, and nothing writes it until the second pull request of [issue #713](https://github.com/melian-agent/melian/issues/713). The coordinator chose this shape on 2026-12-05, as a choice of approach and not a ruling, so this decision goes to the maintainer through its pull request.

## Why

Problem: a probing run's planner and prober report under one key today. The key is `lens.<name>@<version>@<level>`, which `lensSource` builds. `report_finding` must therefore keep one report of a finding and drop the other. [The attacking review on issue #713](https://github.com/melian-agent/melian/issues/713#issuecomment-7431431666) found eight ways the second pull request's redesign fails if the planner gets a key without the readers changing with it. The fourth: a shared record refuses a sighting under a source the record checks do not know, so a round that writes the planner's sightings fails to record.

Solution: the planner's role goes in the version string, after the level. A field on the source was the other choice. Both choices cost an older reader the same, as the next section shows, and the field costs more everywhere else:

- `findingSourceSchema` in core and every record schema that holds a source are strict, so a field changes each of them.
- `producerKey`, `check@version`, would have to fold the role in, which changes the key of every producer, static checks included.
- Every reader that compares a check and a version would also compare the role.

The string shape leaves every stored sighting's key as it is, so nothing migrates and no stored version changes. The role is spelt `planner`: it names who reported, as "prober" does, and no level has that name.

## What an older build does

A build older than this change refuses a record set that holds a planner's sighting, and so would any other shape. Its lens payload check requires every sighting to name `<version>@<level>`, and it refuses a field, a payload version or a record kind it does not know. `RecordSet.of` fails the whole set when a counted record's payload is refused.

These commands read shared records under the payload checks:

- `melian findings --records dir:<path>`. `RecordedRound.of` reads the set, and a set that fails its checks reads as not reviewed, naming "its records fail their checks". An older build fails closed here: it shows no verdict rather than a wrong one.
- `melian dismiss --records dir:<path>`. It parses the dismissal it writes and a copy of that dismissal already in the store, and no other payload. An older build refuses only a held copy whose sighting names a planner's source, which only a newer build can have written.
- `melian records relay`. It checks the batch it adds, and only that batch: `GitRecordStore` parses the records it adds and reads `melian/state`'s other records as envelopes alone. An older build refuses to relay a round that holds a planner's sighting, so the round is not shared. It writes nothing.

No review reads `melian/state`. `melian review --records dir:<path>` checks the records it writes. From the store it reads only the round manifests it chains to, never a lens or verification payload. A builder's own-build round, with or without `--records`, therefore never reads a planner's sighting another build wrote. `melian doctor` reads `melian/state`'s file names, not payloads.

A reader that accepts a planner's sighting must also read it, or this change turns a refusal into a verdict that differs from the writing host's. Two readers on the recorded-round path look a run up by its source after the checks pass. `verifyingAt` in `packages/pipeline/src/recorded-round.ts` says whether a source's level verifies, which decides whether an unverified finding is capped. `configsFor` in `packages/pipeline/src/configurations.ts` maps a source to its lens variant, which decides the finding's resolution and the policy's fingerprint. Both list every source `lensSources` returns, the planner's included. A planner's finding therefore resolves, is capped, and fingerprints as its run's would. Adding those keys changes no lookup a stored source already made, since the fingerprint holds only the entries findings resolve through.

What follows for us:

- This pull request is the whole reader. It lands first and writes nothing.
- The second pull request of [issue #713](https://github.com/melian-agent/melian/issues/713), the first writer, does not merge until every open branch that runs its own build against shared records holds this change. The `melian round` workflow and its relay run the default branch's build, so they read and relay a planner's sighting as soon as both changes are on it.

## The rules

1. `sourceVersion` accepts a lens source of `<version>`, `<version>@<level>`, or `<version>@<level>@planner`, and nothing else. It refuses `<version>@planner`, which has no level; `<version>@<level>@plan`; `<version>@<level>@planner@planner`; and an empty third segment.
2. A lens record's payload carries `probe`, whether the run probes. A record whose run probes holds sightings under the run's source and the run's planner's source. A record whose run does not probe holds the run's source alone, since only a probing run has a planner. The check refuses a planner's sighting from another lens, version or level.
3. A verification record's claim, an account's producer and a dismissal's sighting each name a source with no run beside it, so none can say whether the run probed. Each accepts a planner's source for any levelled run. This loosens the check. Those payloads carry nothing to tighten it with. Adding the run's `probe` to each would change three stored shapes, for a check that `sourceVersion` already bounds to a lens's own version, a real level and the one role.
4. In the second pull request, a tie in `adjudicate` at equal severity is broken by a stated rule: the run's own source speaks before its planner's, by the maintainer's ruling of 2026-12-05 on [issue #713](https://github.com/melian-agent/melian/issues/713#issuecomment-7431499496). It does not rest on the order of two strings. `<version>@<level>` happens to sort before `<version>@<level>@planner`, so the rule is written beside the sort, and a test names the ruling and fails if the order flips.
5. Melian names these sources through one authority in `packages/pipeline/src/lens-tools.ts`. `lensSources(name, version, level)` returns the run's source and, when a level is given, its planner's; this pull request's readers use it. The second pull request adds `lensRunOf(source)`, which parses any lens source back to its run, and replaces `lensSource` at every writer and every reader off the recorded-round path. Core's `sourceVersion` keeps its own parse for records, and a test holds the two to the same shapes.
