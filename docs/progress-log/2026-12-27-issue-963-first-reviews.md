Four reviews read `908ddc544`, the first head of [pull request #965](https://github.com/melian-agent/melian/pull/965): Codex's, the `melian round`, a round by the branch's own build, and the review of record. None would have blocked it. Two rounds' design lenses found one problem each, and the review of record found four small ones. All are answered in one batch.

| What was wrong | Who found it | What it does now |
| --- | --- | --- |
| A refutation can rest on a file its record does not cite, such as the one that holds a guard, and outlived an edit to it. So could a lowering. On `melian/state`, 36 of 70 refutations rest on such a file | the own-build round, `77e231ca854cc991` | Both lapse once a file their evidence names changes, compared with the revision the answer was made at |
| Whoever added a version could leave the one before it to count without a thought | the `melian round`, `08952b5ccd4a20d1` | A test fails until the version before says, in `superseded`, why its mild answers count or do not |
| Under a `strict` version a lowered finding went back to the lens's severity and stayed there, whatever a later verifier said | the review of record, R2 | The lowering lapses as a refutation does, and the verifier is asked again |
| A build whose version was on no list never settles its own round | R1 | It still does not. The decision now says to add the version before running a round |
| A comment and a sentence of the decision were false | R3, R4 | Both say what the code does |

R2 also says that an old answer which kept the severity stands beside a new one that lowers it. That is the rule for any two answers, and the decision now names it among what it gives up.

Each fix that changes what the code does began with a failing test. The one for a guard's file fails in `coverage-reader.test.ts`, and over whole reviews on real git in `basis-round.test.ts`, where the guard sits outside the change and only `main` edits it. The old code asked nobody.

[The inventory](2026-12-27-issue-963-first-reviews-mutants.json) covers the fixes alone, `908ddc544` to `4cf39bbf6`: 52 mutants, of which 51 are killed by a named test and one is equivalent. A test added after it, for an answer whose revision the clone lacks, kills none that lived. The attack's 77 tests, fitted to the final form, all pass. A `strict` version made the finding stricter in 152 of 3,000 histories, and milder in none.

## The range round

It read the fixes alone, `908ddc544` to `847e1355c`, and blocked nothing. Its design lens raised two findings, and took the branch's own first draft of the decision as the rule to hold the fixes to.

- **`cfd35e42bba38c71`: the version in use counted for its own build before anyone listed it.** That had answered R1. It is taken out: the maintainer was told that only answers under a listed version count, and a builder can add the line first.
- **`c091f9665ccfa086`: a `strict` version's lowering lapses, where the draft kept it at the lens's severity.** It stays as fixed. He was told that a lenient answer stops counting under `strict`, and that a lowering is one.

Taking it out changes one line that holds one mutant, [killed](2026-12-27-issue-963-listed-alone-mutants.json) by the test of a version nobody listed. The test of such a build's own round first failed with `success`, and passes with `error`.
