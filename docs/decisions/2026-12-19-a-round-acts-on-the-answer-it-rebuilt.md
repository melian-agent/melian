# A round acts on the answer it rebuilt

Amends: [a plan names what it was computed from](2026-12-13-a-plan-names-what-it-was-computed-from.md), what `melian review --plan` does with the plan
Amends: [delta review is computed from records](2026-12-11-delta-review-computed-from-records.md), a host review's verdict
Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), a finding no verifier can judge, and what a carried judgement applies to

Status: for [issue #805](https://github.com/melian-agent/melian/issues/805), the second of three pull requests for [issue #775](https://github.com/melian-agent/melian/issues/775)'s owed-only round. Written before any code, for the coordinator's review. It follows [the revised draft on the issue](https://github.com/melian-agent/melian/issues/805#issuecomment-7672714883), which [an independent review](https://github.com/melian-agent/melian/issues/805#issuecomment-7672684204) shaped. Three choices are the maintainer's, given on 2026-12-15 in the coordinator's session and [recorded on the issue](https://github.com/melian-agent/melian/issues/805#issuecomment-7722633906): a finding no verifier can judge is owed to its lens again, a lens may report on a file it does not owe, and `melian publish` posts a carried finding on this head. He also ruled "policy commit with 805" the same day, [recorded here](https://github.com/melian-agent/melian/issues/805#issuecomment-7723981545); the answer below is the builder's. The coordinator read option A of the publish question as matching by finding ID, with no placement stored; that is its reading, not a ruling. Everything else below is the builder's design.

## Problem

A round that reviews only what is owed acts on answers it did not compute: which files each lens owes, which findings stand, and which the verifier must still judge. An answer stored and read back by a decision is what [the stores-facts decision](2026-12-11-melian-stores-facts-and-derives-state.md) forbids.

Example: a user edits a plan so one row reads `owed: false` and one standing finding is gone, hashes the file, and passes that hash to `--expect-plan`. On a host the hash proves only that the file matches a hash the same user typed. A review that trusted the plan would skip the lens, lose the finding and pass.

## The plan is a cache

A plan is neither a record nor working state. It is a cache of an answer anyone can compute again from git and the records it names, and the review computes it again.

`melian review <range|#pr> --plan <file> --expect-plan <sha256> --records <store>`, before any probe, static check or lens:

1. Refuses a head that shares no history with its base, with that reason, before it reads the plan.
2. Reads the plan's bytes once, hashes them, and refuses unless the hash is `--expect-plan`. It parses the bytes it hashed, never the file again. The hash is a cheap first check, not the authority.
3. Refuses bytes that are not canonical JSON or fail the plan's strict schema for its `v`, and a candidate's finding that core's `Finding.parse` refuses.
4. Refuses a plan whose `changeset`, `base`, `head`, `mergeBases`, or `policy` commit, tier and floor differ from what the review resolves itself. The review reads its policy from that commit.
5. Reads the store `--records` names: a `git:` store at the `melian/state` commit the plan names, never the branch's tip. It refuses a store other than the plan's, a record the plan names that the store lacks, and a `dir:` store whose record set differs from the plan's `records.read`.
6. Computes the answer with `CoverageReader` over those records and git, writes it with `CoverageAnswer.plan`, and refuses unless the canonical bytes equal the plan's.

A refusal ends the review not reviewed, with its cause. `--plan` without `--expect-plan` or without `--records` is a usage error, exit 64. Step 6 binds the build too: a plan from a build with another `coverageVersion`, another reader, or another `LENS.md` or standards digest computes to other bytes and is refused.

`melian review --records <store>` with no plan computes the answer the same way, from the store's current state, and acts on it. A plan adds nothing to what the review acts on. It lets a round job that holds logins prove, before any head code runs, that it acts on the answer a job without logins computed.

## Where each fact comes from

| Fact | Its source | What checks it |
| --- | --- | --- |
| What a lens variant owes a file, and at what level | The answer the review computed | The rebuild, against the plan |
| Which findings stand, how they resolve, and whether they block | That answer: each standing sighting's finding as its lens record holds it, severity included | The rebuild; a plan's finding holds no body |
| What a carried candidate is | A finding standing with no judgement that applies now | The rebuild |
| Who recorded a carried candidate | The lens records of its standing sightings, by ID, each with the SHA-256 of the canonical JSON of its finding | The reader, against the records |
| `covered` | The lens names with no owed row in an answer the reader computed | The relay computes it again |
| The merge bases | The review's own `git merge-base --all`, replace refs and grafts off | Compared with the plan's `mergeBases` |

## Each lens reads what it owes

`ChangeLenses` narrows each lens variant's `covers` to the files the answer owes it. A pair whose floor is `skip` has no row and stays outside the filter: triage may still raise that lens and run it, as today, by A5 of [the plan decision](2026-12-13-a-plan-names-what-it-was-computed-from.md).

A lens name is skipped with the cause `covered` when every variant of that name owes nothing and triage raised none of its `skip`-floor pairs. Two variants of one name share one check, so a name with one owed variant runs that variant on its owed files alone. A lens triage skipped under a `skip` floor states `triage`.

A lens record states what its run was shown, prompt and `read_diff` alike, as today. `read_diff` still serves every changed file. A lens may report a finding on a changed file it does not owe, by the maintainer's ruling of 2026-12-15, and the finding stands like any other. A test of the filter has its fake model call `read_diff` on a file the lens does not owe, so the test fails if the record leaves that file out.

`covered` means one thing everywhere: a lens name with no owed row in an answer the reader computed. `TierAccount.allowSkip` takes `covered` from the review's own answer. The relay computes the answer itself, over the batch's records and the store, and passes its own `covered` to `tier.refusal`. So a relay refuses a `covered` skip no answer of its own backs.

Static checks and guardrails are not lenses. They run on every round, and an answer never skips them. A test shows a round with nothing owed still runs each, that one of them blocks, and the test fails with the checks removed.

With several merge bases every row is owed, so every lens reads every file, and its records cover nothing later, as the reader already decides. A changeset with no records owes everything.

## Resume and reuse

The answer's canonical hash joins the review's working-state key, so a crashed review resumed with another answer, or none, starts afresh: no lens run or verifier outcome is reused across answers. The answer's hash is the hash of the plan the review wrote in step 6, which equals the plan file's hash when there is one. A carried candidate and a fresh candidate of one finding ID merge into one candidate with both sets of sightings, so the verifier is asked once.

## A carried candidate

A carried candidate is a lens finding from an earlier round's record that stands now, with no judgement that applies under the present state.

- **What the verifier is told.** The verification task takes a new optional input, `carried`, beside `candidates`, and its version goes from 7 to 8, with a reopen test from a version 7 task that main's code wrote. The verifier receives each carried finding quoted as data, as it receives this round's findings, with one line outside the boundary: an earlier round reported it at an earlier head, and the files it cites are unchanged since. It judges the finding against the present head.
- **Where its judgement lands.** In this round's verification record, as a claim: the finding's ID, `cited` from the review's own clone, the outcome, and `from`, a list of pairs of a lens record ID and the SHA-256 of the canonical JSON of the finding as that record holds it. The pairs must equal the finding's standing sightings exactly. Two sightings with different text are two pairs, and the verifier is shown each text. `from` changes the claim's strict schema, so the verification payload goes from version 5 to 6, and a build that knows version 5 refuses it. A carried finding is never written into this round's lens records.
- **Why it cannot be forged.** The reader applies a carried judgement only where `from` equals the standing sightings, and every pair names a lens record in the set whose finding hashes to that value. So the judgement stands on its own records. A hand-made plan cannot make it apply to text no record holds, and step 6 refuses such a plan first.
- **Why it cannot be replayed.** A plan for another revision is refused. A plan computed from the same records gives the same answer, so a replayed plan is current or refused. A judgement applies only where its `cited` matches the present state.
- **When it runs.** The verifier runs whenever the answer names a candidate, even when nothing is owed. `confirmed`, `plausible` and `refuted` count as judged. Anything else is asked once more; a claim still unjudged fails the verifier's check with the cause `unjudged`, by [the unjudged decision](2026-12-12-an-unjudged-claim-leaves-the-review-unreviewed.md).

### A finding no verifier can judge

By the maintainer's ruling of 2026-12-15, option B:

- **A probing lens's finding.** Its evidence rests on probe reruns this round's store does not hold, so no verifier can judge it here. It is not a candidate. Its lens variant owes the finding's file again, with the new reason `probedFinding`, while the finding stands with no judgement that applies. The lens reruns on that file and reports afresh or stays silent. A fresh sighting of the same ID is then this round's, and the verifier judges it with its probes.
- **A finding whose lens has left the policy.** No present variant of its name applies to its file, so the finding is gone: it is neither standing nor a candidate. A new review would drop such findings today, so this matches it.

`probedFinding` is a new `ReadReason` and a new row reason in the plan, so `coverageVersion` stays and the plan's `v` stays 1: no reader of a plan has shipped.

## The records a round relied on

The round record's `relied`, manifest version 2, lists every record the answer it acted on relied on: the covering records of each row it did not run, the lens records of every standing sighting, the records of every judgement that applies, and the round records that make each of those count. Not `records.read`, which holds every record the reader read, relied on or not. `relied` says what the round leaned on; it is not enough to compute the answer again, since a record that voids a read or makes a file owed is not relied on, and only the whole set decides.

### The policy commit a round was written under

[Issue #810](https://github.com/melian-agent/melian/issues/810)'s review found that no record names the policy commit a round was written under. The maintainer ruled "policy commit with 805" on 2026-12-15. This decision adds no stored fact for it. Builder's reasoning:

- Coverage already binds to policy. Each file a lens record states it was shown carries its policy digest, and the reader owes a file whose digest differs now, by [the own-standards decision](2026-12-12-a-file-digest-names-its-own-standards.md). A reader under a newer policy that changes what a lens owes a file reads that file owed.
- Verdicts already bind to policy. The account names the resolution policy's fingerprint, and a reader under another resolution policy reads the round not reviewed.
- A round that acted on a plan acted on an answer computed under the base's policy, which the round's revision names. The plan is a cache of that answer, so its hash names nothing a later reader cannot compute again from the records and git.

What no record states is the tier the round ran under. A round's account names the tier's checks, and the account reader checks them against the base's tier, by [the tier decision](2026-12-15-the-stored-round-reader-checks-the-account-against-its-tier.md). If the maintainer wants the commit stored anyway, the cheapest place is the account, as a new payload version; this decision does not do it.

## A host review's verdict

With `--records`, plan or not, the review computes the answer in its own process before any probe and reviews only what is owed. It writes its own round record before it computes the verdict, since the reader counts a lens record only when a complete round names it. Its verdict is the reader's answer over the store plus its own new records, under this revision's check results, as the Actions status will read it:

- not reviewed when a file is still owed, a configured check did not run, or a candidate stayed unjudged;
- failure when a standing lens finding blocks, or a static or guardrail finding of this revision blocks;
- success otherwise.

A missing answer is not reviewed. The local store's lifecycle never hides a finding the answer holds standing: a finding dismissed only in the local store still counts. A test dismisses a finding in the store, computes an answer that holds it standing, and shows the verdict counts it. A review with no `--records` reviews as today.

## Publishing a carried finding

By the maintainer's ruling of 2026-12-15, option A: `melian publish` posts a carried finding inline on this head when it stands and blocks or acknowledges, unless the published document shows it already posted. By the coordinator's reading of that option, given on 2026-12-15, the match is by finding ID and no placement is stored: a finding is carried only while its cited files are unchanged, so a comment posted at an earlier head still sits on the code it named.

## A later check of a fix

[Issue #855](https://github.com/melian-agent/melian/issues/855) will hand the lens that raised a finding its findings whose cited code changed, and ask it to say which are fixed. This decision builds none of it. It leaves room in one place: the answer and the plan would gain a list beside the rows and candidates, of fallen sightings by lens variant, each with its record ID and finding hash as `from` holds them. The round would hand each variant its list as an escalated run is handed carried findings, and the lens record would name each finding it refuted. That list joins the rebuild in step 6 like every other part of the plan, so it needs no check of its own. Adding it raises the plan's `v`.

[Pull request #847](https://github.com/melian-agent/melian/pull/847), which lets a revert pay off a fallen finding's file, changes the reader's rows and adds no stored fact. This decision depends on nothing it adds: whichever reader a build holds, its plan and its rebuild agree.

## Readers and writers

| Fact | Writer or reader | Who | Test |
| --- | --- | --- | --- |
| Plan bytes | writer | `melian coverage --plan`, from [issue #799](https://github.com/melian-agent/melian/issues/799) | #799's same-inputs-same-bytes test |
| Plan hash | reader | `melian review --expect-plan` | A one-byte change is refused before any lens runs |
| Plan bytes | reader | rebuild | A plan with only `owed` flipped and its hash recomputed is refused; so is one with a finding deleted |
| Plan bytes | reader | strict parse | Non-canonical bytes, an unknown field, a wrong `v`, and a candidate `Finding.parse` refuses are each refused |
| `changeset`, `base`, `head` | reader | `melian review --plan` | A plan for another value is refused, one test per field |
| `mergeBases` | reader | `melian review --plan` | A plan naming one base on a change with two is refused |
| `policy` | reader | `melian review --plan` | Another commit, tier or floor is refused; a changed `LENS.md` is refused by the rebuild |
| `records` | reader | `melian review --plan` | A plan naming a record the store lacks is refused, as is another store, and a `git:` store is read at the plan's commit, not its tip |
| Owed rows | reader | `ChangeLenses` filter | A lens owed one of two files is offered one; its fake model reads the other with `read_diff`, and the record names both |
| `skip`-floor pair | reader | triage | Triage raises a `skip`-floor lens with no row, and it runs |
| Two variants of one name | reader | `covered` | A name with one owed variant runs; only a name with none owed is skipped |
| `covered` skip | writer | review | The check record says `covered` |
| `covered` skip | reader | `TierAccount.allowSkip` | A `covered` skip of a lens the answer owes a file fails the review |
| `covered` skip | reader | relay | A relayed round with a `covered` skip its own answer does not back is refused; one it backs is accepted |
| `triage` skip | writer | review | The check record says `triage` |
| Checks when nothing is owed | writer | the round | Every static check and guardrail ran and one blocks; the test fails with the checks removed |
| Answer hash in working state | reader | resume | A review resumed with another plan starts afresh and reuses no outcome |
| Carried candidate | reader | verification task version 8 | The verifier's first request quotes the carried finding as data; a version 7 task main wrote reopens |
| Carried and fresh candidate | reader | candidate merge | One finding ID, carried and fresh, makes one verifier request |
| `from` | writer | verification record version 6 | The claim's pairs equal the standing sightings; `cited` comes from the clone |
| `from` | reader | `CoverageReader` | A claim whose `from` misses a sighting, or whose hash differs, applies nowhere |
| Verification payload version 6 | reader | a build that knows version 5 | It refuses the record |
| `probedFinding` | writer | `CoverageReader` | A probing lens's standing, unjudged finding owes its file to its variant and is no candidate |
| A lens that left the policy | reader | `CoverageReader` | Its finding is neither standing nor a candidate |
| Carried finding | reader | `RecordedRound`, render, compare and export | A confirmed carried finding renders and exports once, as a finding of this head |
| Carried finding | reader | `melian publish` | Posted inline once; a finding the published document holds by ID is not posted again |
| `relied` | writer | round record | A round that relied on one covering record lists it, and not the other records it read |
| Own round record | writer | host review | The verdict counts a finding of the review's own lens record |
| Reader's answer | reader | host verdict | A standing blocking finding from another round fails the review; a finding dismissed only in the local store still counts |
| Reader | reader | `CoverageReader` | Two arrival orders of the same records give the same answer, and so does the answer rebuilt after every derived document is deleted |
| Empty answer | reader | host verdict | A change with nothing owed and nothing standing succeeds when the checks pass |
| No merge base | reader | `melian review --plan` | Refused with that reason before the plan is read |

## Keys

The plan's hash joins [the identity guideline](../guidelines/identity.md)'s table. A match decides only that the review read the plan its caller named, as a first check; the rebuild decides what the review acts on. The key is the SHA-256 of the plan file's exact bytes, with nothing excluded.

A carried claim's `from` holds a second key: a finding hash, the SHA-256 of the canonical JSON of the finding as its lens record holds it. A match decides that a judgement applies to that sighting. Nothing is excluded: two texts of one finding are two keys, so a judgement made on one text never applies to the other.

## What this gives up

- `--plan` needs the records, so a plan cannot travel without its store.
- A lens offered only its owed files sees the other changed files only through `read_diff`. [The file-content decision](2026-12-07-delta-review-is-coverage-by-file-content.md) names the same cost for unchanged files.
- A carried finding's text comes from an earlier head. Only a writer's head can plant text there, which is inside the boundary the maintainer accepted on 2026-12-11 and 2026-12-12.
- A probing lens's unjudged finding costs a lens run on its file at every round until a fresh sighting is judged or a dismissal applies.
- A host review with `--plan` acts on the store as the plan's commit held it. A later dismissal waits for the next plan.
