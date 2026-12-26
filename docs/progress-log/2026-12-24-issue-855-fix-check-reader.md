# The reader ends a fallen sighting's debt on a confirmed fix check

For [issue #855](https://github.com/melian-agent/melian/issues/855), part 1 of 3 of [the fix-check decision](../decisions-archive/2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), stacked on [pull request #892](https://github.com/melian-agent/melian/pull/892). It adds the stored shapes and the reader's rule. Nothing writes them yet, so no debt ends until [issue #895](https://github.com/melian-agent/melian/issues/895) hands the lists to the lenses and [issue #896](https://github.com/melian-agent/melian/issues/896) has the verifier judge the answers.

## The problem

A lens reports F on `a.ts`. The author fixes it, F's file changes, and F's sighting falls. Until now the lens owed `a.ts` for `changedFinding` until it sighted F again, so a fix that worked could never end the debt. The decision lets the lens answer "fixed" with a report of the guard, and the verifier confirm it by refuting F at the code the check rests on.

## What changed

- [The shared-key decision](../decisions-archive/2026-12-24-a-fix-and-its-doubt-share-one-finding-key.md) amends the fix-check decision in two places: a doubt is found from the claim's own `from` key, and a `checked` entry is `{ entry, finding, cited, probe }`.
- `FindingKey` in `packages/core/src/finding-key.ts` is the pair a claim's `from` already held: a lens record's ID and `canonicalHash` of the finding as that record holds it. The claim writer and the reader now both build it through `FindingKey.of`.
- The reader's answer and plan name each sighting by that pair too, through `FindingKey`. It replaces the `SightingName` type [pull request #892](https://github.com/melian-agent/melian/pull/892) added.
- Lens record payload version 5 in `packages/core/src/record-payloads.ts` adds `delivery.handed`, `checked` and `held`. The validator refuses an answer or restatement of an entry the run was not handed, and a list out of order or with an entry twice. It also refuses a fixed report another lens wrote, and one whose `cited` leaves out a file it cites. `lensFindings` lists a fixed report only when it flags an injection attempt.
- `FixChecks` in `packages/pipeline/src/coverage-reader.ts` ends a variant's debt for a fallen sighting only when a verification claim refutes it and names its key and the checking record. One round must name both records. The checking run must be the variant's own finished version 5 run, which answered the entry and did not restate it. The claim and the answer must state every path the fallen sighting cites, at the present entries. A probing sighting also needs a probe in the answer, `probed` naming the checking record, and a handed entry not held by the fallback. The claim must be on the fixed report's text, under the committed verifier route and version.
- A claim on a check of that report that does not refute it is a doubt and keeps the debt, whatever verifier, route or run wrote it. It holds until a file it cites has moved from the entry it states, by the maintainer's ruling "855 doubt follows its files" of 2026-12-24.
- No check ends anything while the changeset holds a lens record older than version 4, or an injection no dismissal lifts, in a sighting, a fixed report or a lens record no round names.
- `melian coverage` prints each confirmed check, and its JSON lists them under `checks`. The plan does not hold them, so its version does not change.

## Choices of the builder's

- A lens record with no revision that flags an injection stops every check, since no dismissal can be judged against a head it does not name.
- Two confirming claims end one debt once; the answer names the first by verification record ID, so arrival order decides nothing.

## Tests

`packages/core/test/finding-key.test.ts` changes each input of the key in turn. `packages/core/test/lens-payload-v5.test.ts` covers the shape and each refusal. `packages/pipeline/test/coverage-reader.test.ts` adds "a confirmed fix check ends a fallen sighting's debt": each test changes one input of a confirmed check, so only that condition decides, and the suite reads the same records in reverse and rebuilt.

## Mutation proof

The reader and the payload validator decide what a verdict leaves owed, so their mutants were proved by hand at 7bc2794fa, the head that took in `main` with [pull request #892](https://github.com/melian-agent/melian/pull/892). They come from `melian mutants list origin/main...HEAD --claims-in` for `finding-key.ts`, `record-payloads.ts`, `findings.ts` and `coverage-reader.ts`. The inventory is [2026-12-24-issue-855-fix-check-reader-mutants.json](2026-12-24-issue-855-fix-check-reader-mutants.json). Of its 347 claimed mutants, 55 fall to a test that stood before and 282 to a new one, each run alone against its named test, which passed unmutated first. The other 10 are equivalent, each with its reason.
