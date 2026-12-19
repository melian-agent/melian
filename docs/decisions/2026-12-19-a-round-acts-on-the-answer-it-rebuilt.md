# A round acts on the answer it rebuilt

Amends: [a plan names what it was computed from](2026-12-13-a-plan-names-what-it-was-computed-from.md), what `melian review --plan` does with the plan
Amends: [delta review is computed from records](2026-12-11-delta-review-computed-from-records.md), a host review's verdict
Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), a finding no verifier can judge, and what a judgement applies to
Amends: [the account record](2026-11-16-account-record.md), the policy commit an account names

Status: for [issue #805](https://github.com/melian-agent/melian/issues/805), the second of three pull requests for [issue #775](https://github.com/melian-agent/melian/issues/775)'s owed-only round. Written before any code, for the coordinator's review. It follows [the revised draft on the issue](https://github.com/melian-agent/melian/issues/805#issuecomment-7672714883), which [an independent review](https://github.com/melian-agent/melian/issues/805#issuecomment-7672684204) shaped. Three choices are the maintainer's, given on 2026-12-15 in the coordinator's session and [recorded on the issue](https://github.com/melian-agent/melian/issues/805#issuecomment-7722633906): a finding no verifier can judge is owed to its lens again, a lens may report on a file it does not owe, and `melian publish` posts a carried finding on this head. He also ruled "policy commit with 805" the same day, [recorded here](https://github.com/melian-agent/melian/issues/805#issuecomment-7723981545); the answer below is the builder's. The coordinator read option A of the publish question as matching by finding ID, with no placement stored; that is its reading, not a ruling. Everything else below is the builder's design.

Revised after [an independent review](https://github.com/melian-agent/melian/pull/857#issuecomment-7875745284) of the first draft. One question it raised, what ends a probing lens's finding no verifier can judge, is the maintainer's and still open; [A finding no verifier can judge](#a-finding-no-verifier-can-judge) marks it.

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
5. Reads the store `--records` names. A plan names a `git:` store by the URL its remote resolves to, never by the remote's name, and the review compares stores by that URL. It fetches `melian/state` from that URL now and refuses unless the plan's commit is the tip or an ancestor of it, then reads the store at the plan's commit. A commit some earlier run fetched from another remote, such as a fork's `melian/state`, is not an ancestor of the base repository's tip and is refused. It refuses a store other than the plan's, a record the plan names that the store lacks, and a `dir:` store whose record set differs from the plan's `records.read`.
6. Computes the answer with `CoverageReader` over those records and git, writes it with `CoverageAnswer.plan`, and refuses unless the canonical bytes equal the plan's.

A refusal ends the review not reviewed, with its cause. `--plan` without `--expect-plan` or without `--records` is a usage error, exit 64. Step 6 binds the build wherever it matters: a plan from another build is refused when that build's answer differs from this one's, and accepted when the two builds agree.

`melian review --records <store>` with no plan computes the answer the same way, from the store's current state, and acts on it. The answer always reads policy from a revision, as `melian coverage` does: a pull request's from the base the provider reports, a range's from its base. A range whose head is checked out still runs its lenses from the working tree today, so such a review refuses, with that reason, whenever the answer holds a row it did not owe: a lens from the head's files must not decide what the base's lenses covered. A plan adds nothing to what the review acts on. It lets a round job that holds logins prove, before any head code runs, that it acts on the answer a job without logins computed.

## Where each fact comes from

| Fact | Its source | What checks it |
| --- | --- | --- |
| What a lens variant owes a file, and at what level | The answer the review computed | The rebuild, against the plan |
| Which findings stand, how they resolve, and whether they block | That answer: each standing sighting's finding as its lens record holds it, severity included | The rebuild; a plan's finding holds no body |
| What a carried candidate is | A finding standing with no judgement that applies now | The rebuild |
| Who recorded a carried candidate | The lens records of its standing sightings, by ID, each with the SHA-256 of the canonical JSON of its finding | The reader, against the records |
| `covered` | The lens names with no owed row in an answer the reader computed | The relay computes it again, under the policy commit the account names |
| The policy commit | The review's own resolution of its policy source, written into the account | The relay, against the base the gate approved |
| Whether a judgement still applies | Its claim's verifier model and version, against the present verifier route and version | The reader |
| The merge bases | The review's own `git merge-base --all`, replace refs and grafts off | Compared with the plan's `mergeBases` |

## Each lens reads what it owes

`ChangeLenses` narrows each lens variant's `covers` to the files the answer owes it. A pair whose floor is `skip` has no row and stays outside the filter: triage may still raise that lens and run it, as today, by A5 of [the plan decision](2026-12-13-a-plan-names-what-it-was-computed-from.md).

A lens name is skipped with the cause `covered` when every variant of that name owes nothing and triage raised none of its `skip`-floor pairs. Two variants of one name share one check, so a name with one owed variant runs that variant on its owed files alone. A lens triage skipped under a `skip` floor states `triage`.

A lens record states what its run was shown, prompt and `read_diff` alike, as today. `read_diff` still serves every changed file. A lens may report a finding on a changed file it does not owe, by the maintainer's ruling of 2026-12-15, and the finding stands like any other. A test of the filter has its fake model call `read_diff` on a file the lens does not owe, so the test fails if the record leaves that file out.

`covered` means one thing everywhere: a lens name with no owed row in an answer the reader computed. `TierAccount.allowSkip` takes `covered` from the review's own answer. The relay computes an answer only when the batch holds a `covered` skip. It reads the records of the `melian/state` tip it is about to write onto, plus the batch, under the policy commit the batch's account names, and passes its own `covered` to `tier.refusal`. So a relay refuses a `covered` skip no answer of its own backs. A batch with no `covered` skip relays as today.

Static checks and guardrails are not lenses. They run on every round, and an answer never skips them. A test shows a round with nothing owed still runs each, that one of them blocks, and the test fails with the checks removed.

With several merge bases every row is owed, so every lens reads every file, and its records cover nothing later, as the reader already decides. A changeset with no records owes everything.

## Resume and reuse

The answer's canonical hash joins the review's working-state key, so a crashed review resumed with another answer, or none, starts afresh: no lens run or verifier outcome is reused across answers. The answer's hash is the hash of the plan the review wrote in step 6, which equals the plan file's hash when there is one. A carried candidate and a fresh candidate of one finding ID merge into one candidate with both sets of sightings, so the verifier is asked once. The working-state key is a key in [the identity guideline](../guidelines/identity.md)'s sense, and gains a row there; [Keys](#keys) gives it.

## A carried candidate

A carried candidate is a lens finding from an earlier round's record that stands now, with no judgement that applies under the present state, so the verifier must judge it in this round. A carried finding is wider: any finding this round's verdict counts whose standing sightings are all in earlier rounds' records, judged or not. A carried candidate becomes a carried finding once judged; a carried finding judged in an earlier round was never a candidate here.

- **What the verifier is told.** The verification task takes a new optional input, `carried`, beside `candidates`, and its version goes from 7 to 8, with a reopen test from a version 7 task that main's code wrote. The verifier receives each carried finding quoted as data, as it receives this round's findings, with one line outside the boundary: an earlier round reported it at an earlier head, and the files it cites are unchanged since. It judges the finding against the present head.
- **Where its judgement lands.** In this round's verification record, as a claim: the finding's ID, `cited` from the review's own clone, the outcome, and `from`, a list of pairs of a lens record ID and the SHA-256 of the canonical JSON of the finding as that record holds it. A carried finding is never written into this round's lens records.
- **Why it cannot be forged.** See [What a judgement applies to](#what-a-judgement-applies-to), which holds for every claim, carried or fresh.
- **Why it cannot be replayed.** A plan for another revision is refused. A plan computed from the same records gives the same answer, so a replayed plan is current or refused. A judgement applies only where its `cited` matches the present state.
- **When it runs.** The verifier runs whenever the answer names a candidate, even when nothing is owed. `confirmed`, `plausible` and `refuted` count as judged. Anything else is asked once more; a claim still unjudged fails the verifier's check with the cause `unjudged`, by [the unjudged decision](2026-12-12-an-unjudged-claim-leaves-the-review-unreviewed.md).

### What a judgement applies to

The reader's rule today, in `Judgements.of`, applies a claim when the claims name every standing sighting's source and their cited entries match. It compares no finding text, and a finding's ID leaves out its failure scenario and evidence. So a claim can judge a text its verifier never saw. Example: round 1 sights F with a P0 failure scenario, and no verifier judges it. Round 2's lens reports F again, with a P3 scenario at the same source and cited entries. The verifier refutes the P3, the claim applies to both sightings, and F reads refuted though nobody judged the P0.

So every claim of verification payload version 6, fresh or carried, carries `from`, and the reader applies such a claim only where:

- `from` equals the finding's standing sightings exactly, each pair naming a lens record in the set whose finding hashes to that value. Two sightings with different text are two pairs, and the verifier is shown each text.
- The present verifier route accepts the claim's `model`, and its `version` is the present verifier version. A claim that fails either is no judgement now, and its finding is a candidate again. This is a reader rule over facts the claim already stores, as the `model` reason is for reads.

A claim of payload version 5 or earlier carries no `from`. The reader applies one only where the round that names its verification record also names the lens record of every standing sighting, so the verifier was shown every text that stands. Otherwise it applies nowhere.

`from` changes the claim's strict schema, so the verification payload goes from version 5 to 6, and a build that knows version 5 refuses it. A judgement stands on its own records, so a hand-made plan cannot make it apply to text no record holds, and step 6 refuses such a plan first.

### A finding no verifier can judge

**A probing lens's finding.** A sighting is a probing lens's when its lens record states `probe: true`. Its evidence rests on probe reruns this round's store does not hold, so no verifier can judge it here, and it is not a candidate. By the maintainer's ruling of 2026-12-15, option B, its lens variant owes the finding's file again, with the new reason `probedFinding`, while the finding stands with no judgement that applies. The lens reruns on that file. A fresh sighting of the same ID is this round's, and the verifier judges it with its probes.

What ends the finding when the rerun stays silent is open, and the maintainer's to rule. The reader never lets a later read's silence end a standing sighting, by his rulings of 2026-12-20 on [pull request #847](https://github.com/melian-agent/melian/pull/847). So, as written, a silent rerun leaves the finding standing and unjudged, and every later round reads not reviewed until the file changes or a dismissal applies. The options before him are to accept that, to let a probing lens's full read end the sighting, to rely on [issue #855](https://github.com/melian-agent/melian/issues/855)'s explicit check of the fix, with one of those until it lands, or to rerun the earlier probes so the verifier can judge. This paragraph changes with his answer.

**A finding whose lens has left the policy.** No present variant of its name applies to its file, so the finding is gone: it is neither standing nor a candidate. A new review would drop such findings today, so this matches it.

`probedFinding` is a new `ReadReason` and a new row reason in the plan, so `coverageVersion` stays and the plan's `v` stays 1: no reader of a plan has shipped.

## The records a round relied on

The round record's `relied`, manifest version 2, lists every record the answer it acted on relied on: the covering records of each row it did not run, the lens records of every standing sighting, the records of every judgement that applies, and the round records that make each of those count. Not `records.read`, which holds every record the reader read, relied on or not. `relied` says what the round leaned on; it is not enough to compute the answer again, since a record that voids a read or makes a file owed is not relied on, and only the whole set decides.

### The policy commit a round was written under

[Issue #810](https://github.com/melian-agent/melian/issues/810)'s review found that no record names the policy commit a round was written under. The maintainer ruled "policy commit with 805" on 2026-12-15.

A pull request's policy is the base branch's tip the provider reports, while its revision's base is the merge base. So two rounds at one revision can be written under two policy commits, when the base branch moves between them, and nothing the revision names tells them apart. Example: `main` merges a standards change while a round runs. The relay, computing `covered` under the newer base, owes a file the round honestly skipped, refuses the round's `covered` skip and drops the whole batch, blocking findings included.

So the account names its policy commit, the commit the review resolved its policy source to, as account payload version 4. A version 3 account names none; a relay refuses a version 3 batch that holds a `covered` skip, and a reader takes it as before for everything else. The relay refuses an account whose policy commit is not the base the gate approved, `--expect-base`, and computes `covered` under that commit. Coverage and verdicts already bind to policy through each file's policy digest and the account's resolution fingerprint; the commit adds the one fact they cannot say, which revision of the policy the round ran under.

## A host review's verdict

With `--records`, plan or not, the review computes the answer in its own process before any probe and reviews only what is owed. It writes its own round record before it computes the verdict, since the reader counts a lens record only when a complete round names it. Its verdict is the reader's answer over the store plus its own new records, under this revision's check results, as the Actions status will read it:

- not reviewed when a file is still owed, a configured check did not run, or a candidate stayed unjudged;
- failure when a standing lens finding blocks, or a static or guardrail finding of this revision blocks;
- success otherwise.

A missing answer is not reviewed. The local store's lifecycle never hides a finding the answer holds standing: a finding dismissed only in the local store still counts. A test dismisses a finding in the store, computes an answer that holds it standing, and shows the verdict counts it. A review with no `--records` reviews as today.

The verdict renders every standing finding it counts, carried findings included, so a review never fails on a finding it does not show. That holds in part (a), before publishing a carried finding lands.

Today the reader applies a dismissal when any one standing sighting matches it, so a `--records` verdict could count a finding dismissed that the host's own review reopens. [Issue #807](https://github.com/melian-agent/melian/issues/807) makes a dismissal apply only where it matches every standing sighting. Part (a)'s host verdict therefore waits for #807 to merge, so it never fails open on a dismissal.

## Publishing a carried finding

By the maintainer's ruling of 2026-12-15, option A: `melian publish` posts a carried finding inline on this head when it stands and blocks or acknowledges, unless the published document shows it already posted. By the coordinator's reading of that option, given on 2026-12-15, the match is by finding ID and no placement is stored: a finding is carried only while its cited files are unchanged, so a comment posted at an earlier head still sits on the code it named.

## A later check of a fix

[Issue #855](https://github.com/melian-agent/melian/issues/855) will hand the lens that raised a finding its findings whose cited code changed, and ask it to say which are fixed. This decision builds none of it. It leaves room in one place: the answer and the plan would gain a list beside the rows and candidates, of fallen sightings by lens variant, each with its record ID and finding hash as `from` holds them. The round would hand each variant its list as an escalated run is handed carried findings, and the lens record would name each finding it refuted. That list joins the rebuild in step 6 like every other part of the plan, so it needs no check of its own. Adding it raises the plan's `v`.

[Pull request #847](https://github.com/melian-agent/melian/pull/847), which lets a revert pay off a fallen finding's file, changes the reader's rows and adds no stored fact. This decision depends on nothing it adds: whichever reader a build holds, its plan and its rebuild agree. Part (a) lands its own edits to the reader after #847 only so the two never edit `coverage-reader.ts` at once.

## Two pull requests

The work lands in two, by the coordinator's agreement on the approach.

- **(a)** The plan as a cache, each lens reading what it owes, `covered` in the review and the relay, the account's policy commit, the working-state key, `relied`, the host verdict and its rendering. It also carries verification payload version 6 and the reader's rules in [What a judgement applies to](#what-a-judgement-applies-to): without them a round that acts on the answer would apply a fresh refutation to a text nobody judged, and fail open. Its edits to `coverage-reader.ts` wait for [pull request #847](https://github.com/melian-agent/melian/pull/847), and its host verdict waits for [issue #807](https://github.com/melian-agent/melian/issues/807).
- **(b)** Carried candidates: the verification task's `carried` input and version 8, the merge of carried and fresh candidates, `probedFinding`, a lens that left the policy, and publishing a carried finding.

## Readers and writers

| Fact | Writer or reader | Who | Test |
| --- | --- | --- | --- |
| Plan bytes | writer | `melian coverage --plan`, from [issue #799](https://github.com/melian-agent/melian/issues/799) | #799's same-inputs-same-bytes test |
| Plan hash | reader | `melian review --expect-plan` | A one-byte change is refused before any lens runs |
| Plan bytes | reader | rebuild | A plan with only `owed` flipped and its hash recomputed is refused; so is one with a finding deleted |
| Plan bytes | reader | strict parse | Non-canonical bytes, an unknown field, a wrong `v`, and a candidate `Finding.parse` refuses are each refused |
| `changeset`, `base`, `head` | reader | `melian review --plan` | A plan for another value is refused, one test per field |
| `mergeBases` | reader | `melian review --plan` | A plan naming one base on a change with two is refused |
| `policy` | reader | `melian review --plan` | Another commit, tier or floor is refused, one test each |
| `records` | reader | `melian review --plan` | A plan naming a record the store lacks is refused, as is another store by resolved URL; a `git:` store is read at the plan's commit, not its tip; a commit that is not the fetched tip or its ancestor is refused |
| Policy source | reader | `melian review --records` | A checked-out range whose answer holds a covered row is refused; its answer reads policy from the base, not the working tree |
| Policy commit | writer | account version 4 | The account names the commit the review resolved its policy to |
| Policy commit | reader | relay | An account naming another commit than `--expect-base` is refused; `covered` is computed under the account's commit, so a base that moved since does not refuse an honest skip |
| Account version 3 | reader | relay | A version 3 batch with a `covered` skip is refused; one without relays as today |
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
| `from` | writer | verification record version 6 | Every claim, fresh and carried, carries pairs equal to the standing sightings; `cited` comes from the clone |
| `from` | reader | `CoverageReader` | A claim whose `from` misses a sighting, or whose hash differs, applies nowhere; a fresh refutation of a P3 text does not judge a standing P0 text of the same ID |
| Version 5 claim | reader | `CoverageReader` | Applies where its round names every standing sighting's record, and nowhere else |
| Verifier model and version | reader | `CoverageReader` | A claim whose model the present route does not accept, or whose version differs, applies nowhere, and its finding is a candidate again |
| Verification payload version 6 | reader | a build that knows version 5 | It refuses the record |
| `probedFinding` | writer | `CoverageReader` | A standing, unjudged finding whose record states `probe: true` owes its file to its variant and is no candidate |
| A lens that left the policy | reader | `CoverageReader` | Its finding is neither standing nor a candidate |
| Carried finding | reader | `RecordedRound`, render, compare and export | A confirmed carried finding renders and exports once, as a finding of this head; in (a), a host verdict that fails on another round's finding renders it |
| Carried finding | reader | `melian publish` | Posted inline once; a finding the published document holds by ID is not posted again |
| `relied` | writer | round record | A round that relied on one covering record lists it, and not the other records it read |
| Own round record | writer | host review | The verdict counts a finding of the review's own lens record |
| Reader's answer | reader | host verdict | A standing blocking finding from another round fails the review; a finding dismissed only in the local store still counts; a dismissal matching one of two standing sightings does not dismiss the finding |
| Reader | reader | `CoverageReader` | Two arrival orders of the same records give the same answer, and so does the answer rebuilt after every derived document is deleted |
| Empty answer | reader | host verdict | A change with nothing owed and nothing standing succeeds when the checks pass |
| No merge base | reader | `melian review --plan` | Refused with that reason before the plan is read |

## Keys

The plan's hash joins [the identity guideline](../guidelines/identity.md)'s table. A match decides only that the review read the plan its caller named, as a first check; the rebuild decides what the review acts on. The key is the SHA-256 of the plan file's exact bytes, with nothing excluded.

The review's working-state key gains the answer's canonical hash. A match decides that a resumed review reuses a lens run or verifier outcome; the hash makes two answers never share one. Nothing is excluded from the answer's bytes. A review with no answer keys none, as today.

A claim's `from` holds a third key: a finding hash, the SHA-256 of the canonical JSON of the finding as its lens record holds it. A match decides that a judgement applies to that sighting. Nothing is excluded: two texts of one finding are two keys, so a judgement made on one text never applies to the other.

## What this gives up

- `--plan` needs the records, so a plan cannot travel without its store.
- A lens offered only its owed files sees the other changed files only through `read_diff`. [The file-content decision](2026-12-07-delta-review-is-coverage-by-file-content.md) names the same cost for unchanged files.
- A carried finding's text comes from an earlier head. Only a writer's head can plant text there, which is inside the boundary the maintainer accepted on 2026-12-11 and 2026-12-12.
- A probing lens's unjudged finding costs a lens run on its file at every round until a fresh sighting is judged or a dismissal applies.
- A host review with `--plan` acts on the store as the plan's commit held it. Any record written since, a dismissal, a judgement or another round's lens record, waits for the next plan.
- A dismissal the host's own review inherits from a root finding lives only in the local store. In a `--records` review the finding reads live until someone shares a dismissal at this revision with `melian dismiss --records`.
- A claim of payload version 5 applies only where its round named every standing sighting's record, so some earlier judgements are asked again once.
- A change to the verifier's route or instructions asks every standing finding again once.
