# A round acts on the answer it rebuilt

Amends: [a plan names what it was computed from](2026-12-13-a-plan-names-what-it-was-computed-from.md), what `melian review --plan` does with the plan
Amends: [delta review is computed from records](2026-12-11-delta-review-computed-from-records.md), a host review's verdict
Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), a finding no verifier can judge, and what a judgement applies to
Amends: [the account record](2026-11-16-account-record.md), the policy commit an account names

Status: for [issue #805](https://github.com/melian-agent/melian/issues/805), the second of three pull requests for [issue #775](https://github.com/melian-agent/melian/issues/775)'s owed-only round. Written before any code, for the coordinator's review. It follows [the revised draft on the issue](https://github.com/melian-agent/melian/issues/805#issuecomment-7672714883), which [an independent review](https://github.com/melian-agent/melian/issues/805#issuecomment-7672684204) shaped. Three choices are the maintainer's, given on 2026-12-15 in the coordinator's session and [recorded on the issue](https://github.com/melian-agent/melian/issues/805#issuecomment-7722633906): a finding no verifier can judge is owed to its lens again, a lens may report on a file it does not owe, and `melian publish` posts a carried finding on this head. He also ruled "policy commit with 805" the same day, [recorded here](https://github.com/melian-agent/melian/issues/805#issuecomment-7723981545); the answer below is the builder's. The coordinator read option A of the publish question as matching by finding ID, with no placement stored; that is its reading, not a ruling. Everything else below is the builder's design.

Revised after [an independent review](https://github.com/melian-agent/melian/pull/857#issuecomment-7875745284) of the first draft, and again after a second. The maintainer ruled on 2026-12-20, "805 lean on 855", on what ends a probing lens's finding no verifier can judge; [A finding no verifier can judge](#a-finding-no-verifier-can-judge) sets it out.

## Problem

A round that reviews only what is owed acts on answers it did not compute: which files each lens owes, which findings stand, and which the verifier must still judge. An answer stored and read back by a decision is what [the stores-facts decision](2026-12-11-melian-stores-facts-and-derives-state.md) forbids.

Example: a user edits a plan so one row reads `owed: false` and one standing finding is gone, hashes the file, and passes that hash to `--expect-plan`. On a host the hash proves only that the file matches a hash the same user typed. A review that trusted the plan would skip the lens, lose the finding and pass.

## The plan is a cache

A plan is neither a record nor working state. It is a cache of an answer anyone can compute again from git and the records it names, and the review computes it again.

`melian review <range|#pr> --plan <file> --expect-plan <sha256> --owed-from <store>`, before any probe, static check or lens:

1. Refuses a head that shares no history with its base, with that reason, before it reads the plan.
2. Reads the plan's bytes once, hashes them, and refuses unless the hash is `--expect-plan`. It parses the bytes it hashed, never the file again. The hash is a cheap first check, not the authority.
3. Refuses bytes that are not canonical JSON or fail the plan's strict schema for its `v`, and a candidate's finding that core's `Finding.parse` refuses.
4. Refuses a plan whose `changeset`, `base`, `head`, `mergeBases`, or `policy` commit, tier and floor differ from what the review resolves itself. The review reads its policy from that commit. A range whose head is checked out reads its policy from the working tree, so its plan is always refused here.
5. Reads the store `--owed-from` names. A plan names a `git:` store by the repository its remote resolves to, never by the remote's name or URL text: `github:<owner>/<name>`, lower-cased, read by the same parser that gives a pull request's changeset ID its repository, so `git@github.com:o/r` and `https://github.com/o/r` name one store and no credential in a URL reaches the plan. A remote that names no GitHub repository cannot carry a plan, and `--plan` refuses it. The review compares stores by that name, and refuses, with or without a plan and before it reads the store, a `git:` store whose name is not the repository the pull request's changeset ID names: `trust.writers: true` trusts the writers of the repository's own `melian/state`, and a fork's writers are not those. A range's changeset ID names no repository, and git configuration says nothing trustworthy about whose a remote is, so a range review reads only a `dir:` store. It fetches `melian/state` from that URL now and refuses unless the plan's commit is the tip or an ancestor of it, then reads the store at the plan's commit. A commit some earlier run fetched from another remote, such as a fork's `melian/state`, is not an ancestor of the base repository's tip and is refused. It refuses a store other than the plan's, a record the plan names that the store lacks, and a `dir:` store whose record set differs from the plan's `records.read`. A plan names a `dir:` store by its path, byte for byte, so such a plan holds on one host only, as the plan decision says. [Issue #799](https://github.com/melian-agent/melian/issues/799)'s writer names a store by the raw `--records` text today; (a2) changes it to these names. Reading at a commit other than the tip needs a read at a given commit on the git store adapter, since `GitRecordStore` reads only the tip; (a1) adds it for the relay and `RecordedRound`.
6. Computes the answer with `CoverageReader` over those records and git, writes it with `CoverageAnswer.plan`, and refuses unless the canonical bytes equal the plan's.

A refusal ends the review not reviewed, with its cause. `--plan` without `--expect-plan` or without `--owed-from` is a usage error, exit 64. Step 6 binds the build wherever it matters: a plan from another build is refused when that build's answer differs from this one's, and accepted when the two builds agree.

`melian review --owed-from <store>` with no plan computes the answer the same way, from the store's current state, and acts on it. The answer always reads policy from a revision, as `melian coverage` does: a pull request's from the base the provider reports, a range's from its base. A range whose head is checked out still runs its lenses from the working tree today, so such a review refuses, with that reason, whenever the answer holds a row it did not owe: a lens from the head's files must not decide what the base's lenses covered.

`--owed-from` names the store the review reads, `git:<remote>` or `dir:<path>`. It is a new option, apart from `--records dir:<path>`, which still names where the review exports its records, so the `melian round` workflow's call today stays a full review. `--owed-from` and `--records` may not name one `dir:` path, so a review never reads what it is writing; `--owed-from dir:X --records dir:X` is a usage error. `--owed-from` counts its store's records only when the base's root `melian.yaml` writes `trust.writers: true` out, as `melian coverage --records` does. It refuses a pull request whose head is not a branch of the base repository, with that reason: by rule 6 of [the shared-record decision](2026-11-13-shared-record-behind-a-store-port.md), whatever `trust.writers` says, a record of a fork's head covers nothing unless the base's pinned key signed it, and no key is pinned or signing built today. The relay refuses a batch with a non-null basis for such a head, so none reaches `melian/state` for `RecordedRound` to read.

A review resumed after a crash computes the answer again before it attaches to anything. With a plan it reads the store at the plan's commit, as the first attempt did. With no plan, the first attempt's working state holds the `melian/state` commit it read, and a resume reads a `git:` store at that commit; a `dir:` store is listed again. Either way, an answer that differs from the first attempt's has another hash, so the resume starts afresh, as [Resume and reuse](#resume-and-reuse) says. A plan adds nothing to what the review acts on. It lets a round job that holds logins prove, before any head code runs, that it acts on the answer a job without logins computed.

## Where each fact comes from

| Fact | Its source | What checks it |
| --- | --- | --- |
| What a lens variant owes a file, and at what level | The answer the review computed | The rebuild, against the plan |
| Which findings stand, how they resolve, and whether they block | That answer: each standing sighting's finding as its lens record holds it, severity included | The rebuild; a plan's finding holds no body |
| What a carried candidate is | A finding standing with no judgement that applies now | The rebuild |
| Who recorded a carried candidate | The lens records of its standing sightings, by ID, each with the SHA-256 of the canonical JSON of its finding | The reader, against the records |
| `covered` | The lens names with no owed row in an answer the reader computed | The relay and `RecordedRound` compute it again from the account's basis |
| The basis: the policy commit and the records the answer read | The review's own resolution of its policy source and its store, written into the account | The relay, against the base the gate approved |
| Whether a judgement still applies | Its claim's verifier model and version, against the present verifier route and version | The reader |
| The merge bases | The review's own `git merge-base --all`, replace refs and grafts off | Compared with the plan's `mergeBases` |

## Each lens reads what it owes

`ChangeLenses` narrows each lens variant's `covers` to the files the answer owes it. A pair whose floor is `skip` has no row and stays outside the filter: triage may still raise that lens and run it, as today, by A5 of [the plan decision](2026-12-13-a-plan-names-what-it-was-computed-from.md).

A lens name is skipped with the cause `covered` when every variant of that name owes nothing and triage raised none of its `skip`-floor pairs. Two variants of one name share one check, so a name with one owed variant runs that variant on its owed files alone. A lens triage skipped under a `skip` floor states `triage`.

A lens record states what its run was shown, prompt and `read_diff` alike, as today. `read_diff` still serves every changed file. A lens may report a finding on a changed file it does not owe, by the maintainer's ruling of 2026-12-15, and the finding stands like any other. A test of the filter has its fake model call `read_diff` on a file the lens does not owe, so the test fails if the record leaves that file out.

`covered` means one thing everywhere: a lens name with no owed row in an answer the reader computed. `TierAccount.allowSkip` takes `covered` from the review's own answer. The relay computes an answer for every batch whose account names a basis. It reads the store state the basis names, alone and never with the batch, under the basis's policy commit, and passes its own `covered` to `tier.refusal`, as [the policy commit section](#the-policy-commit-a-round-was-written-under) sets out. So a relay refuses a `covered` skip no answer of its own backs. A batch whose account writes `basis: null` relays as today.

Static checks and guardrails are not lenses. They run on every round, and an answer never skips them. A test shows a round with nothing owed still runs each, that one of them blocks, and the test fails with the checks removed.

With several merge bases every row is owed, so every lens reads every file, and its records cover nothing later, as the reader already decides. A changeset with no records owes everything.

## Resume and reuse

The answer's canonical hash joins the review's working-state key, so a crashed review resumed with another answer, or none, starts afresh: no lens run or verifier outcome is reused across answers. The answer's hash is the hash of the plan the review wrote in step 6, which equals the plan file's hash when there is one. A carried candidate and a fresh candidate of one finding ID merge into one candidate with both sets of sightings, so the verifier is asked once. The working-state key is a key in [the identity guideline](../guidelines/identity.md)'s sense, and gains a row there; [Keys](#keys) gives it.

## A carried candidate

A carried candidate is a lens finding from an earlier round's record that stands now, with no judgement that applies under the present state, so the verifier must judge it in this round. A carried finding is wider: any finding this round's verdict counts whose standing sightings are all in earlier rounds' records, judged or not. A carried candidate becomes a carried finding once judged; a carried finding judged in an earlier round was never a candidate here.

- **What the verifier is told.** The verification task takes a new optional input, `carried`, beside `candidates`, and its version goes from 7 to 8, with a reopen test from a version 7 task that main's code wrote. The verifier receives each carried finding quoted as data, as it receives this round's findings, with one line outside the boundary: an earlier round reported it at an earlier head, and the files it cites are unchanged since. It judges the finding against the present head.
- **Where its judgement lands.** In this round's verification record, as a claim: the finding's ID, `cited` from the review's own clone, the outcome, and `from`, a list of pairs of a lens record ID and the SHA-256 of the canonical JSON of the finding as that record holds it. A carried finding is never written into this round's lens records.
- **Why it cannot be forged.** See [What a judgement applies to](#what-a-judgement-applies-to), which holds for every claim, carried or fresh.
- **Why it cannot be replayed.** A plan for another revision is refused, and a judgement applies only where its `cited` matches the present state. A plan for this revision computed at an older store commit is accepted: its answer is true of the store as that commit held it, and the account names that state, so the relay and every reader check the round against the same state the round acted on. What it misses is any record written since. Records only add facts, so the risk is a fact that would have owed more or blocked: a later round's injection sighting, or its standing blocking finding. One pull request's `melian round` runs one at a time, under the workflow's concurrency group, so on Actions no round of the same pull request writes in between. A host round run beside an Actions round on one pull request is outside that. For example, both start from one basis; the host round finds a blocking injection, but the Actions round passes and relays first. The host's relay then finds another round's records past its basis and is refused, so the shared records hold only the passing round and `melian/review` reads success. The refused relay prints that the store moved since the round began and that the host must review again from the fresh store; its findings reach the shared records only through that fresh round. **This limit awaits the maintainer's answer**: the builder wrote it, and the coordinator put it to him on 2026-12-20 as a trust cost.
- **When it runs.** The verifier runs whenever the answer names a candidate, even when nothing is owed. `confirmed`, `plausible` and `refuted` count as judged. Anything else is asked once more; a claim still unjudged fails the verifier's check with the cause `unjudged`, by [the unjudged decision](2026-12-12-an-unjudged-claim-leaves-the-review-unreviewed.md).

### What a judgement applies to

The reader's rule today, in `Judgements.of`, applies a claim when the claims name every standing sighting's source and their cited entries match. It compares no finding text, and a finding's ID leaves out its failure scenario and evidence. So a claim can judge a text its verifier never saw. Example: round 1 sights F with a P0 failure scenario, and no verifier judges it. Round 2's lens reports F again, with a P3 scenario at the same source and cited entries. The verifier refutes the P3, the claim applies to both sightings, and F reads refuted though nobody judged the P0.

So every claim of verification payload version 6, fresh or carried, carries `from`, and the reader applies such a claim only where:

- `from`, a set sorted by record ID and then hash, with no pair twice, equals the finding's standing sightings exactly, each pair naming a lens record in the set whose finding hashes to that value. Two sightings with different text are two pairs, and the verifier is shown each text. A claim for one source carries every pair, not only its own source's, so each claim names everything its verifier saw.
- The rule that already holds, that the claims name every standing sighting's source and their cited entries match, still holds beside it.
- The committed verifier route accepts the claim's `model`, by its `accept` list or, with none, its model and fallbacks, never a preference file's override; and its `version` is the present verifier version. A claim that fails either is no judgement now, and its finding is a candidate again. This is a reader rule over facts the claim already stores, as the `model` reason is for reads.

A claim of payload version 5 or earlier carries no `from`. The reader applies one only where the round that names its verification record also names the lens record of every standing sighting, so the verifier was shown every text that stands. Otherwise it applies nowhere.

A finding's hash is of its canonical JSON as its lens record holds it, so a lens payload migration that changes that JSON lapses every judgement of the findings it touches, and they are asked again once.

`from` changes the claim's strict schema, so the verification payload goes from version 5 to 6, and a build that knows version 5 refuses it. A judgement stands on its own records, so a hand-made plan cannot make it apply to text no record holds, and step 6 refuses such a plan first.

### A finding no verifier can judge

**A probing lens's finding.** A sighting is a probing sighting when its lens record states `probe: true` and its source is the run's own, not the planner's `@planner` source, which reports by reading. The marker says which sightings need probes before a judgement can end them, and it is coarse: a prober's claim made by reading is marked too, which fails closed. Its evidence rests on probe reruns only its own run's store holds, so a verifier shown other evidence cannot judge it.

The rule is one invariant, by the maintainer's ruling of 2026-12-20, "805 rule over evidence", [recorded by the coordinator on this pull request](https://github.com/melian-agent/melian/pull/857#issuecomment-7881980173): **a judgement ends a probing sighting only when its verifier was shown a fresh sighting of the same finding, from the run's own source, carrying its own probe result, from a variant that claims the earlier sighting's record by version or digest.** A sighting carries its own probe result when its finding names the `probe` that `run_probe` returned for it; a sighting reported by reading, the planner's included, carries none, whatever its record states. A variant claims a record by version or digest as [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md) sets out; that decision's fallback, which gives a record no present variant claims to every variant of its name, never counts here. The fresh sighting may sit in the earlier sighting's own record or a later one: a run's probes die with its run's store, so an earlier sighting's own probes can never be shown again, and by the maintainer's earlier ruling of 2026-12-20, "805 fresh probes judge earlier", [recorded here](https://github.com/melian-agent/melian/pull/857#issuecomment-7879326703), a later probe result judges it. A version 6 claim records `probed`, the sorted IDs of the lens records holding the fresh sightings whose probe results its verifier was shown. The reader takes a record in `probed` only where it is also in the claim's `from`, the round naming the claim's verification record also names it, and it holds a fresh sighting of the claim's finding that meets the rule, so a claim cannot claim probes its round never ran. Everything else reads not reviewed: a finding with a standing probing sighting that no claim the rule allows judges is not a candidate, and while it stands the answer reads not reviewed directly. Every path by which a claim can apply to a sighting obeys the rule:

- **A fresh candidate in this round.** Candidates are formed per finding, so a finding whose standing sightings include an unjudged probing sighting is a candidate only when this round also holds a fresh sighting of it that meets the rule; the verifier is then shown its probe result, and the claim's `probed` names its record. Any other fresh sighting does not make it a candidate: one from a lens that runs no probes, one reported by reading, or one from a variant that does not claim the earlier record by version or digest.
- **A carried candidate.** A finding with a standing, unjudged probing sighting is never carried.
- **The merge of carried and fresh candidates.** It carries a probing sighting's pair into a claim only under the first path; otherwise the finding is no candidate.
- **An earlier round's version 6 claim, read by the reader.** It applies to a probing sighting only through `probed`, and only as the rule allows, whatever its `from` holds.
- **A version 5 claim.** It carries no `probed`. It applies only where its round names every standing sighting's record, by [What a judgement applies to](#what-a-judgement-applies-to). Before (a2) no round names a lens record it did not run or reuse with that run's stored probes, and a reused probing run hands its verifier its stored reruns and probe evidence, as the lens request's and verification request's rows in [the identity guideline](../guidelines/identity.md) say, so a version 5 round that names a probing sighting's record showed its verifier those probes. (a1) confirms that in code with a test.
- **Adjudication's merge of other finding IDs into one defect.** A claim is kept per sighting, and a refuted report leaves out only its own, so a refutation of another report never reaches the probing sighting.

By the maintainer's ruling of 2026-12-15, option B, part (b) adds that its lens variant owes the finding's file again, with the new reason `probedFinding`, so the lens reruns on that file with its probes, and the first path applies when the rerun sights the finding with its own probe result.

What ends the finding when the rerun stays silent is [issue #855](https://github.com/melian-agent/melian/issues/855)'s explicit check, by the maintainer's ruling of 2026-12-20, "805 lean on 855", [recorded by the coordinator on this pull request](https://github.com/melian-agent/melian/pull/857#issuecomment-7878469885). The reader still never lets a later read's silence end a standing sighting, as his rulings on [pull request #847](https://github.com/melian-agent/melian/pull/847) say.

- **Until #855 lands.** A silent rerun leaves the finding standing and unjudged, so the round reads not reviewed until the file changes or a dismissal applies. A probing lens's finding therefore needs a fix that changes its file, or a dismissal, to stop blocking review.
- **Once #855 lands.** The lens that raised the finding is handed it and asked whether it still holds. A report in its lens record that names the finding as fixed or refuted ends the sighting; silence still ends nothing. The list [A later check of a fix](#a-later-check-of-a-fix) describes carries it.

**A finding whose lens has left the policy.** No present variant of its name applies to its file. Its sighting still stands while its cited entries are unchanged, as [the file-content decision](2026-12-07-delta-review-is-coverage-by-file-content.md) says of every unchanged finding, but no lens can rerun it and no verifier its lens's evidence. So it is no candidate, and while it stands the answer reads not reviewed, until its file changes or a dismissal applies. A policy change cannot turn a standing finding into success without a fix or a dismissal.

`probedFinding` is a new `ReadReason` and a new row reason in the plan, so `coverageVersion` stays and the plan's `v` stays 1: no reader of a plan has shipped.

## The records a round relied on

The round record's `relied`, manifest version 2, lists every record the answer it acted on relied on: the covering records of each row it did not run, the lens records of every standing sighting, the records of every judgement that applies, and the round records that make each of those count. Not `records.read`, which holds every record the reader read, relied on or not. `relied` says what the round leaned on; it is not enough to compute the answer again, since a record that voids a read or makes a file owed is not relied on, and only the whole set decides.

### The policy commit a round was written under

[Issue #810](https://github.com/melian-agent/melian/issues/810)'s review found that no record names the policy commit a round was written under. The maintainer ruled "policy commit with 805" on 2026-12-15.

A pull request's policy is the base branch's tip the provider reports, while its revision's base is the merge base. So two rounds at one revision can be written under two policy commits, when the base branch moves between them, and nothing the revision names tells them apart. The relay already reads policy at `--expect-base`. The readers that come later do not: `RecordedRound`, which `melian findings --records` uses, reads the round under its own policy source at read time. A round with a `covered` skip says nothing true under another policy, and the reader must know which one it acted under.

So account payload version 4 names the answer's basis: `policy`, the commit the answer read its policy at, and `store`, the store state it read. For a `git:` store that is `{ git: <commit> }`, the `melian/state` commit the answer read the changeset's whole record set at. For a `dir:` store it is `{ dir: <ids> }`, the sorted IDs of every record the answer read. A `dir:` store is the host's own, trusted as the host is, by the review that read it. A `dir:` basis is a bare list of IDs, which the job that wrote the account could write, so no later reader trusts one. A review with no `--owed-from` writes `basis: null`, and its round can hold no `covered` skip. The answer always reads policy from a revision, so a basis never names a working tree. A build that knows version 3 refuses version 4, by the strict schema, and a test shows it.

One rule governs a `covered` skip: **it is backed only by records that were in the shared store before the round began, all of them.** The round's own records never back it, nor do records written since. A list of IDs alone would let an account leave out a record that voids a read, such as an injection sighting; a commit names a whole store state, and stays one hash however many rounds the changeset has. A round that read an answer leans on its basis whether or not it skips a lens: a lens it offered only its owed files covered the rest from the basis, and a finding judged in an earlier round stands in the answer without any record of this round. So every round whose account names a basis is read at it, and each reader obeys the rule:

- **The round.** It computes its answer before any lens runs, from the store at the basis, so its own records cannot enter.
- **The relay.** It requires a `git:` basis whose commit is the `melian/state` tip it writes onto or an ancestor of it, and every changeset record at that tip and not at the basis is a record of the batch, byte for byte, and is no round record but the batch's own, so no other round's record of the changeset landed since the round began and none is left out. A repeat of a relay that landed part of its batch, as `melian records relay` tells its user to do, finds only its own records past the basis and goes on to land the rest; a repeat of one that landed all of it lands nothing and decides nothing new. A batch carrying a copy of a record another round landed after the basis is refused, since that round's record is on the tip and not in the batch. A record another relay landed before its round record counts for nothing to any reader until a round names it, as [A host review's verdict](#a-host-reviews-verdict) says. Tests: a repeat after half the batch landed is accepted and lands the other half; a batch holding a copy of an injection sighting another round landed after the basis is refused. It computes `covered` from that state alone, never with the batch, under `basis.policy`, which must be `--expect-base`. It refuses a batch holding a lens record of a lens the round skips as `covered`: today `RelayBatch` does not, since `TierAccount.allowSkip` reads only the skipped records when it grants leave by cause, so a ran record beside a `covered` skip passes.
- **`RecordedRound`.** It requires the basis commit to be the tip it reads or an ancestor, and computes `covered` from the changeset's records at that commit alone. Rounds reach `melian/state` only through the relay, which checked equality when it wrote, and records leave the store only with their whole changeset, so the records at the basis are still all there. It reads a round that holds a lens record of a lens it skips as `covered` not reviewed.
- **A `dir:` basis.** Backs nothing for any reader after the review that wrote it: the relay refuses a batch whose account names one, and `RecordedRound`, against any store, reads a round whose account names one not reviewed, `covered` skip or not, since the round may have offered its lenses only their owed files. The host's own review computes its verdict itself, so a `dir:` basis changes nothing there.

A commit that is off the tip's history, or cannot be read, makes the relay refuse and the reader read the round not reviewed.

`RecordedRound` decides a round with a basis as the host review decided it, by the rules in [A host review's verdict](#a-host-reviews-verdict): the reader's answer over the changeset's records at the basis plus the records the round names. So a finding that stands at the basis counts in the stored verdict, carried and already judged alike, and the stored reading is never more lenient than the review that wrote it. A test: a round owed one file per lens, beside a P1 finding confirmed in an earlier round on a file it did not owe, fails under `melian findings --records`. With this, `melian findings` on a round with a `covered` skip decides it rather than reading it not reviewed. A round whose account writes `basis: null` reads as today. A version 3 account names no basis: the relay refuses a version 3 batch holding a `covered` skip, the reader reads such a round not reviewed, and both take version 3 as before for everything else.

## A host review's verdict

With `--owed-from`, plan or not, the review computes the answer in its own process before any probe and reviews only what is owed. It writes its own round record before it computes the verdict, since the reader counts a lens record only when a complete round names it. Its verdict is the reader's answer over the store plus its own new records, under this revision's check results, as the Actions status will read it:

- not reviewed when a file is still owed, a configured check did not run, a candidate stayed unjudged, or a finding has a standing probing sighting that no claim the rule in [A finding no verifier can judge](#a-finding-no-verifier-can-judge) allows judges;
- failure when a standing lens finding blocks, or a static or guardrail finding of this revision blocks;
- success otherwise.

A standing finding that resolves `acknowledge` is counted and listed for a read, and does not fail the verdict, as [the decision that an Actions round sets `melian/review`](2026-11-07-actions-round-sets-melian-review.md) rules.

A missing answer is not reviewed. The local store's lifecycle never hides a finding the answer holds standing: a finding dismissed only in the local store still counts. A test dismisses a finding in the store, computes an answer that holds it standing, and shows the verdict counts it. A review with no `--owed-from` reviews as today.

The verdict renders every standing finding it counts, carried findings included, so a review never fails on a finding it does not show. That holds in part (a), before publishing a carried finding lands.

Today the reader applies a dismissal when any one standing sighting matches it, so an `--owed-from` verdict could count a finding dismissed that the host's own review reopens. [Issue #807](https://github.com/melian-agent/melian/issues/807) makes a dismissal apply only where it matches every standing sighting. Part (a)'s host verdict therefore waits for #807 to merge, so it never fails open on a dismissal.

## Publishing a carried finding

By the maintainer's ruling of 2026-12-15, option A: `melian publish` posts a carried finding inline on this head when it stands and blocks or acknowledges, unless the published document shows it already posted. By the coordinator's reading of that option, given on 2026-12-15, the match is by finding ID and no placement is stored: a finding is carried only while its cited files are unchanged, so a comment posted at an earlier head still sits on the code it named.

## A later check of a fix

[Issue #855](https://github.com/melian-agent/melian/issues/855) will hand the lens that raised a finding its findings whose cited code changed, and ask it to say which are fixed. By the maintainer's ruling of 2026-12-20 it also ends a probing lens's finding that a rerun left unjudged. This decision builds none of it. It leaves room in one place: the answer and the plan would gain a list beside the rows and candidates, of fallen sightings by lens variant, each with its record ID and finding hash as `from` holds them. The round would hand each variant its list as an escalated run is handed carried findings, and the lens record would name each finding it refuted. That list joins the rebuild in step 6 like every other part of the plan, so it needs no check of its own. Adding it raises the plan's `v`.

[Pull request #847](https://github.com/melian-agent/melian/pull/847), which lets a revert pay off a fallen finding's file, changes the reader's rows and adds no stored fact. This decision depends on nothing it adds: whichever reader a build holds, its plan and its rebuild agree. Part (a) lands its own edits to the reader after #847 only so the two never edit `coverage-reader.ts` at once.

## How it lands

The work lands in two parts, by the coordinator's agreement on the approach.

- **(a)** Everything a verdict needs: the plan as a cache, `--owed-from`, each lens reading what it owes, `covered` in the review, the relay and `RecordedRound`, the account's basis, the working-state key, `relied`, the host verdict and its rendering, verification payload version 6 with the rules in [What a judgement applies to](#what-a-judgement-applies-to), and carried candidates: the verification task's `carried` input, version 8, and the merge of carried and fresh candidates. Without the merge, a finding whose earlier sighting stands could only be judged on texts its verifier never saw, or never judged at all, and a lapsed judgement would never be asked again. Its edits to `coverage-reader.ts` wait for [pull request #847](https://github.com/melian-agent/melian/pull/847), and its host verdict waits for [issue #807](https://github.com/melian-agent/melian/issues/807). In (a), a finding with a standing, unjudged probing sighting is a candidate only when the round holds a fresh sighting of it that meets the rule in that section; otherwise it is no candidate and reads not reviewed, as [A finding no verifier can judge](#a-finding-no-verifier-can-judge) says, so no verifier without its evidence can refute it.
- **(b)** What only owes or publishes: `probedFinding`, which adds owing a probing finding's file again, a lens that left the policy, and publishing a carried finding. Ending a probing finding after a silent rerun is #855's, not (b)'s.

Part (a) itself splits into two stacked pull requests along one seam, and nothing fails open between them:

- **(a1) The reader rules and payload versions.** Verification payload version 6 with `from` and `probed`, written for the texts and probes each verifier was shown; the rules in [What a judgement applies to](#what-a-judgement-applies-to); account payload version 4 and its basis; `covered` in the relay and `RecordedRound` from the basis. Nothing acts on the answer yet: `melian coverage` prints it, a stricter reader only owes more, and every account (a1) writes has `basis: null`. After (a1), an older build that lists a changeset holding verification payload version 6 or account version 4 refuses those records, which fails closed. Its reader edits wait for #847. About 1,400 lines.
- **(a2) The review flow.** `--owed-from`, the plan as a cache, each lens reading what it owes, `covered` in the review, the working-state key, `relied`, carried candidates with the verification task's `carried` input and version 8, and the host verdict. It is the first pull request that acts on the answer, so it carries the merge that lets every candidate be judged, and it waits for #807. About 1,900 lines.

Each part has its own issue: (a1) is [issue #860](https://github.com/melian-agent/melian/issues/860), (a2) is [issue #861](https://github.com/melian-agent/melian/issues/861), and (b) is [issue #862](https://github.com/melian-agent/melian/issues/862).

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
| `records` | reader | `melian review --plan` | A plan naming a record the store lacks is refused, as is another store by its `github:<owner>/<name>` name; a `git:` store is read at the plan's commit, not its tip; a commit that is not the fetched tip or its ancestor is refused |
| Policy source | reader | `melian review --owed-from` | A checked-out range whose answer holds a covered row is refused; its answer reads policy from the base, not the working tree |
| `--owed-from` and `--records` | reader | `melian review` | One `dir:` path for both is a usage error; `--records` alone exports and reviews in full, as today |
| Store repository | reader | `melian review --owed-from` | A `git:` remote that resolves to a fork of the pull request's repository is refused before the store is read, with and without a plan; a range review given a `git:` store is refused |
| Fork head | reader | `melian review --owed-from` | A pull request whose head is not a branch of the base repository is refused, with a store holding a lens record that covers its file |
| Store name | reader | `melian review --plan` | `git@github.com:o/r` and `https://github.com/o/r` name one store; a URL with a credential puts none in the plan; a remote that is no GitHub repository is refused |
| Resume | reader | `melian review --owed-from` | A resume reads a `git:` store at the commit the first attempt read, and starts afresh when the answer differs |
| Basis | writer | account version 4 | The account names the policy commit and, for a `git:` store, the `melian/state` commit, or for a `dir:` store the sorted IDs; a review with no `--owed-from` writes `null` |
| Basis | reader | relay | An account whose policy is not `--expect-base` is refused; a tip holding a changeset record past the basis that is not the batch's, such as another round's injection sighting, is refused, and so is a batch carrying a copy of one; a repeat after half the batch landed is accepted and lands the rest; `covered` comes from the basis state alone, so a batch's own lens record cannot back its skip; a batch holding a lens record of a lens it skips as `covered` is refused; a commit off the tip's history is refused; a `dir:` basis is refused; a batch with a basis for a head that is not a branch of the base repository is refused; a batch with a basis and no `covered` skip is checked the same way |
| Basis | reader | `RecordedRound` | A round with a `covered` skip its basis state alone backs is decided; one holding a lens record of a lens it skips as `covered` reads not reviewed; one whose commit is unreadable or off the tip's history, or whose basis is `dir:`, reads not reviewed; a round with a basis and no `covered` skip counts every finding standing at the basis, so a P1 confirmed earlier on a file it did not owe fails it; a round with `basis: null` reads as today |
| Account version 4 | reader | a build that knows version 3 | It refuses the record |
| Account version 3 | reader | relay and `RecordedRound` | A version 3 round with a `covered` skip is refused or not reviewed; one without reads as today |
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
| `from` | writer | verification record version 6 | Every claim, fresh and carried, carries the sorted pairs of every standing sighting, each shown to its verifier; `cited` comes from the clone |
| `from` | reader | `CoverageReader` | A claim whose `from` misses a sighting, or whose hash differs, applies nowhere; a fresh refutation of a P3 text does not judge a standing P0 text of the same ID |
| Version 5 claim | reader | `CoverageReader` | Applies where its round names every standing sighting's record, and nowhere else |
| Verifier model and version | reader | `CoverageReader` | A claim whose model the committed route does not accept, or whose version differs, applies nowhere, and its finding is a candidate again; a preference route does not widen what is accepted |
| Lapsed judgement | reader | carried candidate | A finding whose judgement lapsed is a carried candidate in the next round and is judged again |
| Verification payload version 6 | reader | a build that knows version 5 | It refuses the record |
| Probing sighting | reader | `CoverageReader` | A finding sighted unjudged by a probing lens in round 1 and by a lens that runs no probes in round 2 is no candidate and reads not reviewed; a refutation whose `probed` lacks a record meeting the rule applies to it nowhere; a fresh sighting from the run's own source naming its `probe`, from a variant that claims the earlier record, makes it a candidate whose claim judges the earlier sighting too, also when the lens was edited between the two rounds; a fresh sighting with no `probe`, a planner's sighting in a probing record, and a sighting from a variant that claims the earlier record only by the fallback each leave it no candidate |
| `probed` | writer | verification record version 6 | A claim lists exactly the lens records holding the fresh sightings whose probe results its verifier was shown |
| Lens left the policy | reader | `CoverageReader` | A standing finding of a lens no present variant applies to its file is no candidate and reads not reviewed; a change to its cited file, or a dismissal, ends it; the test fails if the finding reads gone |
| `probedFinding` | writer | `CoverageReader` | A finding with a standing probing sighting that no claim the rule allows judges owes its file to the variant that claims the sighting's record and is no candidate; a planner's sighting in the same record is no probing sighting and is a candidate |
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

A plan's store name, `github:<owner>/<name>`, lower-cased, is another key. A match decides that the store the review reads is the store the plan was computed from. Left out: the URL's scheme, user, host spelling and any credential, since the parser that names a pull request's repository reads only owner and name. A test drives each form of one repository to one name, and two repositories to two.

A claim's `from` holds another key: a finding hash, the SHA-256 of the canonical JSON of the finding as its lens record holds it. A match decides that a judgement applies to that sighting. Nothing is excluded: two texts of one finding are two keys, so a judgement made on one text never applies to the other.

Part (a) adds each key's row to the identity guideline's table with its code, since none exists before then.

## What this gives up

- `--plan` needs the records, so a plan cannot travel without its store.
- A host round that read a `dir:` store reads not reviewed to `melian findings` and any later reader, `covered` skip or not; only the host's own review decides it.
- Removing or renaming a lens leaves each of its standing findings blocking review, as not reviewed, on every pull request that holds one, until its file changes or someone dismisses it.
- A host round that finds a blocking finding beside an Actions round on the same pull request can be refused at its relay, and its finding waits for a second host round; this limit awaits the maintainer's answer.
- A range review reads only a `dir:` store, and `--owed-from` refuses a fork's pull request until signing lands.
- A lens offered only its owed files sees the other changed files only through `read_diff`. [The file-content decision](2026-12-07-delta-review-is-coverage-by-file-content.md) names the same cost for unchanged files.
- A carried finding's text comes from an earlier head. Only a writer's head can plant text there, which is inside the boundary the maintainer accepted on 2026-12-11 and 2026-12-12.
- A fresh claim judges an earlier probing sighting without its verifier seeing that sighting's own probes, which died with its run's store. The verifier sees the earlier sighting's text, in `from`, and a fresh probe result for the same finding from a variant that claims its record, by the maintainer's rulings of 2026-12-20. After a probing lens is edited, a verifier may judge an earlier version's sighting with the edited lens's probe result, whose prompt may probe differently. A scoped variant edited in both its prompt and its standards claims its earlier records by neither version nor digest, so its earlier probing sightings read not reviewed until their files change or a dismissal applies.
- A probing lens's unjudged finding costs a lens run on its file at every round. Until #855 lands, every such round reads not reviewed until the file changes or a dismissal applies, by the maintainer's ruling of 2026-12-20.
- A review with `--plan` acts on the store as the plan's commit held it. Any record written since, a dismissal, a judgement or another round's lens record, waits for the next plan. The round relies on one pull request's rounds running one at a time.
- A dismissal the host's own review inherits from a root finding lives only in the local store. In an `--owed-from` review the finding reads live until someone shares a dismissal at this revision with `melian dismiss --records`.
- A record of the changeset that reaches `melian/state` by another route while a round runs, such as a host's dismissal once one can be shared there, makes that round's relay refuse its `covered` skip, since it landed after the basis. It fails closed, and the next round relays.
- A claim of payload version 5 applies only where its round named every standing sighting's record, so some earlier judgements are asked again once, as carried candidates.
- A change to the verifier's committed route or instructions asks every standing finding again once, and so does a lens payload migration for the findings it touches, except a probing lens's finding: its judgement lapses, and it is a candidate only when a round holds a fresh sighting of it that meets the rule in [A finding no verifier can judge](#a-finding-no-verifier-can-judge) says; until then it reads not reviewed until its file changes or a dismissal applies. From (b), its file is owed to its variant again, so a rerun can sight it afresh; a silent rerun ends it only once #855 lands, by the maintainer's ruling of 2026-12-20.
