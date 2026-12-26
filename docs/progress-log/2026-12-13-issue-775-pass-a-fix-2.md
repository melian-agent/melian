# Issue #775, pass A, fix 2: what the verifier was sent

This pass fixes the second round of findings on [pull request #804](https://github.com/melian-agent/melian/pull/804), which carries pass A of [issue #775](https://github.com/melian-agent/melian/issues/775). It starts from 47b441ff2. Each fix began with a test that failed there for the reported reason.

- **6448f2c40.** A review now counts as asked only the claims its verify phase sent a verifier. Each stored outcome names its `members`, the report IDs of every claim its candidate carried, once its first request was submitted, and none when nothing was sent. Before, the host counted every candidate as asked, so a verifier refused by policy, or with no credential at plan time, left the claims owed and the review blocked. Now those claims are capped at advisory and the review reads not reviewed without blocking. A route model whose credential fails at run time still counts as sent, since its request was submitted and settled as a model error. Six rows of `verification.test.ts` failed first, and three new tests failed for the reported reason. All then passed.
- **3c5a261bd.** A test holds that the backup model gets its own second ask after the first model fails on its second ask. With `${attempt}` removed from the second ask's request ID, it fails with "the verifier did not judge every claim".
- **bf7417498.** The unverified cap now reads "capped at advisory, since no verifier judgement counted toward it". The wording of fix 1, "the verifier was not asked about it", was false of a verdict main stored, since main capped every unjudged lens report. A test in `render.test.ts` renders a verdict main wrote at dcf0c3573 beside one decided now, and both show the same line. It failed on the fix-1 wording, then passed with the evals goldens, 618 of 618.
- **7ac8a8ce6.** Verification payload version 5 names each outcome's `members`, taken from the same stored outcome the host counts as asked, so a reader owes the same reports. The reasons, the case for a version rather than a derivation, and the consequence for other lanes are in [the decision](../decisions-archive/2026-12-13-a-verification-outcome-names-what-its-verifier-was-sent.md). A version 4 record still reads, each candidate's speaker alone. Six new tests failed at the previous head's sources, and passed after it, with 2,528 tests across the record, reader and verifier files.
- **4461089f1.** The coverage reader now reads a version 5 verification. CI failed on 7ac8a8ce6 because the reader read claims and cited paths only from `v === 4`, so a version 5 refutation judged nothing and its cited paths went unread. Every version from 4 on now reads as 4 does, and `reviewPayloads`, under which the CLI reads its record set, refuses a version past the newest before the reader sees it. Two new tests failed at 7ac8a8ce6 for that reason: the version 5 case of "applies a version %s verification's refutation, and a confirmation over it", and "reads now the entries of every path a record of the changeset cites". All 106 tests of the file then passed.
- **6fc61cb77 and df8360eec.** Four tests kill mutants the earlier tests left alive. A version 4 record whose outcomes name only their candidate owes the report on the reader. The stored `members` are sorted when the speaker has the larger ID. A candidate never sent stores `members: []`. A reused wave outcome that an older build stored without `members` counts its candidate as asked.

Every reader of the verification payload and its version is listed below, with what it does with versions 4, 5 and one past the newest. None skips a version silently now: each reads it, or the record set refuses it first.

| Reader | Version 4 | Version 5 | Past the newest |
|---|---|---|---|
| Payload check, `reviewPayloads.verification` | Its schema; `members` refused | Its schema; `members` required | Refused at `/v` |
| `RecordSet.of` under `reviewPayloads` | Parses | Parses | Fails the set |
| Coverage reader | Reads | Reads, as 4 | Refused by the set |
| Recorded round | Each candidate is asked | The union of `members` | Refused by the set |
| Relay `#facts` and `--check` | Reads `check` and each claim's source | The same, unchanged fields | Refused by the set |
| Main's build at dcf0c3573 | Reads | Refused at `/v` | Refused |

The coverage reader's lens gate, `v === 4`, and dismissal gate, `v === 2`, name the newest versions of their kinds, so they skip nothing today. The test "reads the newest lens and dismissal payload versions" fails when either kind gains a version, so that bump has to revisit the reader.

The regroup finding did not reproduce. A host test with triage and escalation passed before and after the change. The verify phase's candidates follow snippet groups, a dismissed report that joined a group stays in its defect as context, and a report that shares a reporter runs at that reporter's level, so every report of a defect is in `asked` whenever any is. The test "names as asked every report ID of each candidate a verifier model was sent" stands in for it.

Main's build refuses a version 5 payload. A temporary test in a worktree of dcf0c3573 parsed one and got "does not match its schema at /v: must be equal to constant". On this branch, `record-payload-classes.test.ts` checks a version 4 payload that names members against the version 4 schema, which main uses, and it is refused.

Two fixtures were written by main's code at dcf0c3573, the merge of [pull request #798](https://github.com/melian-agent/melian/pull/798), from a detached worktree of that commit with the locked dependencies:

- `packages/core/test/fixtures/unverified-cap-main/verdict.json`, from a temporary test that adjudicated one P1 lens report no verifier judged. Its README gives the call.
- `packages/pipeline/test/fixtures/records-v4-main/recorded.json`, from `capture.mjs` beside it, run with Node 24 and `--conditions=@melian-agent/source`. Two lenses report one line, and the verifier confirms both claims of the one candidate.

## Mutants

[The inventory](2026-12-13-issue-775-pass-a-fix-2-mutants.json) covers 47b441ff2 to df8360eec, with `--claims-in` naming `verification.ts`, `review.ts`, `record-payloads.ts`, `recorded-round.ts`, `review-records.ts`, `code-hashes.ts` and `coverage-reader.ts`. `pipeline/src/adjudication.ts` changed only in a comment and holds no mutant. The 56 generated rows in those files are each claimed: 52 killed by an existing test and 4 by the new tests above. At df8360eec a scratch runner applied each mutant, ran its named test alone by its anchored title, and recorded a kill only when that one test passed unmutated and failed mutated. All 56 were killed, and the worktree was clean after every run.

The design document's adjudication stage now says what asked means and links the decision.
