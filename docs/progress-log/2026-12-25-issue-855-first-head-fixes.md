# Fixes from the first reviews of the fix-check reader

For [issue #855](https://github.com/melian-agent/melian/issues/855), on [pull request #902](https://github.com/melian-agent/melian/pull/902). They follow [the first entry](2026-12-24-issue-855-fix-check-reader.md). The review of record and Melian's rounds read b1ab0d051; Codex's review had not run when these were written.

## What the reviews found, and the fix

Each began as a test that failed on the code before it.

- ae89ccdfc: core accepted an answer to a report whose diff was cut, a probe from a run that did not probe, and an answer the run's planner wrote. It refuses all three. A refusal now names `/checked`, not `/sightings`, and one injection flag is listed once.
- 5a9a1a495: core accepted a refutation of a report with no evidence, and one whose `cited` left out a file its evidence names. It refuses both.
- 5a9a1a495: a doubt in a round that lost a record was ignored. A doubt now counts from any verification record of the changeset, by the coordinator's choice of 2026-12-25.
- 5a9a1a495: a confirmation older than a doubt counted again once the doubted file changed. The coordinator's rule of 2026-12-25 is that a confirmation names each doubt by its verification record and cites its files. The four cases [the attacking review](https://github.com/melian-agent/melian/issues/855#issuecomment-8053682499) broke are tests: an edit put back, a rename, code moved to a new file, and a base that moves.
- 94f1c83b4: a confirmed check closed only a fallen sighting. It closes the one standing sighting it names too, as "Per-sighting refutation" in the fix-check decision requires. Every present variant that owns the sighting's record needs a check of its own.
- 94f1c83b4: no dismissal could lift an injection flagged by a fixed report whose answer also states the files of the report it answers. The reader now judges the flag by the files the flagged report cites.
- 0e5e3bc34: tests for a claim from a refused model, a version 5 record's cited paths, and a claim and a checking record named by two rounds. Two tests that passed whatever the code did are replaced or gone.

## What a round on the fixes found

Melian's round over b1ab0d051...3ea97b237 raised 11 findings, none blocking. They were five points, each fixed.

- One flag was to be listed once, by its ID and producer. A copy with other text was dropped too, and could hold the only flag. Now only an identical copy is dropped, and a round holding two that differ is refused, as before these fixes.
- `melian coverage` listed a check by one of two lens variants as confirmed, though the report stayed open. It now lists a check of a standing report only when the report closes. A check of a fallen report is still listed once it ends one variant's debt, though another variant may owe the file.
- `docs/design.md` said both that a fix check's claim closes nothing and that it closes a report. The first sentence now names the rule it is about.
- The plan's line went back to its text at b1ab0d051, since a fix pass leaves the plan alone.
- The comment on `Sighting` is a plain one, since the class is not exported.

## Left alone

- A fixed report may carry another finding ID than the report it answers, since the answer is tied to that report by its record and hash.
- A doubt still ends when a file only it cites changes, by the maintainer's ruling "855 doubt follows its files".
- A doubt whose own record is lost is not seen. [Issue #905](https://github.com/melian-agent/melian/issues/905) holds it.

## Mutation proof

The changed lines of `record-payloads.ts` and `coverage-reader.ts` guard trust, so their mutants over b1ab0d051...d37e60cc0 were run by hand. The inventory is [2026-12-25-issue-855-first-head-fixes-mutants.json](2026-12-25-issue-855-first-head-fixes-mutants.json). It holds 219 claims. 212 mutants fall to a named test run alone, which passed unmutated first: 142 to a test from before these fixes and 70 to a new one. Seven are equivalent, each with its reason.

The first run left 14 alive. Seven needed tests, which d37e60cc0 adds. One of those mutants let a confirmation that names a doubt close a finding while the doubt still held.

The fixes for the round's findings add 26 mutants over 3ea97b237...4f46383df, in [2026-12-25-issue-855-round-fixes-mutants.json](2026-12-25-issue-855-round-fixes-mutants.json). All 26 fall to a named test run alone: 19 to an earlier test and 7 to a new one.
