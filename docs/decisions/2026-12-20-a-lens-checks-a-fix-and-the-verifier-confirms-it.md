# A lens checks a fix, and the verifier confirms it

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), how a lens variant's debt for a fallen sighting ends
Amends: [a fixed finding stays owed until a revert](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), the check it leaves to issue #855

Status: the design for [issue #855](https://github.com/melian-agent/melian/issues/855), written for [issue #865](https://github.com/melian-agent/melian/issues/865). The coordinator agreed its approach on 2026-12-20, in a message to the builder's session; that is not a ruling. Each paragraph that rests on a ruling of the maintainer's names it. That the verifier judges every "fixed" is his, "855 verifier judges fixed" of 2026-12-20, [recorded by the coordinator on issue #865](https://github.com/melian-agent/melian/issues/865#issuecomment-7882045149). That a probing finding is ended only by its own probes, or by this check, is his "805 drop fresh probes" of 2026-12-20, [recorded by the coordinator on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7882288073).

Choice: a round hands each lens variant the sightings it owes a check for, each with the earlier finding's own text. The variant answers each with one of three things: fixed, still holds, or no answer. "Fixed" is a refutation of that handed sighting, with evidence Melian reads back at the present head. The verifier then judges it against the earlier finding as its record holds it. Only a confirmed "fixed" ends the variant's debt, and only while the code it was shown stands. A probing sighting's "fixed" must rest on a probe the lens planned against that sighting's own claim. Silence still ends nothing.

## Problem

A sighting falls once any path it cites changes. Its lens variant then owes the finding's file for `changedFinding`, and since [the decision of 2026-12-20](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md) nothing pays that debt off while the file is in the change.

Example: `correctness` sights finding F on `src/cart.ts`, citing `src/price.ts`, where `total()` can return `undefined`. The author makes `total()` return `0` instead. F's sighting falls, and every later round owes `src/cart.ts` to `correctness`. A read that finds nothing clears nothing, by the maintainer's ruling "847 narrow to revert" of 2026-12-19. A round that acts on the owed answer, as [pull request #857](https://github.com/melian-agent/melian/pull/857) builds it, therefore reads not reviewed at every later head.

The maintainer asked on 2026-12-19, in the coordinator's session, for the lens "to review the fix to clear it, not just silence". This decision says how.

It serves three rulings:

- "847 remove payoff", 2026-12-20: a fixed finding's file stays owed until its lens sights the finding again or this check exists. The check is the second way out.
- "805 lean on 855" and "805 drop fresh probes", 2026-12-20: a probing finding that no verifier can judge reads not reviewed until its file changes, a dismissal applies, or this check ends it. A fresh probe of the same finding ID no longer ends it, since the ID leaves out the scenario. The check owes that finding's file to its lens, hands it the earlier sighting's own text, and lets only a probe planned against that text end it.
- "847 narrow to revert" and "847 injection changeset", 2026-12-19: silence pays nothing, and an injection flag blocks. "Fixed" is a report, never silence, and an unlifted injection anywhere in the changeset blocks every check.

## Who checks

Each lens variant clears its own debt. A variant owes a check for a sighting when the reader gives it the debt: a fallen sighting that is the variant's, with none of its own sightings of the finding standing at that severity or higher, or a standing probing sighting owed for `probeCheck`, below. A sighting is the variant's by [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md): its record names the variant's version, else the variant's digest at the file. A record that names no present variant falls back to every variant of its name, so each of them owes the check and each answers for itself.

Why each variant: a debt belongs to one variant, so its payment must too. Example: `src/cart.ts` moved from `api/` to `web/`, and both folders define `correctness`. The record names `api`'s version. Only `api`'s variant owes the check, and `web`'s answer would pay nothing.

**A lens that was edited.** An edit to a lens's brief changes its version, not its digest, so the edited variant still claims the record by digest and checks the finding. An edit that changes the file's digest too, such as a new band, leaves the record to the fallback, and every variant of the name checks it. A probing finding is the exception: the fallback never counts for it, as [A probing finding](#a-probing-finding) says.

**A lens that has left the policy.** Its finding is gone, by [pull request #857](https://github.com/melian-agent/melian/pull/857)'s rule: no present variant applies to its file, so the finding neither stands nor owes anything, and nothing is handed.

## Two lists, one mechanism

A variant is handed two kinds of finding, by one mechanism:

1. **Fallen sightings.** The debt for `changedFinding` above.
2. **Standing probing sightings no claim judges.** Since "805 drop fresh probes", [pull request #857](https://github.com/melian-agent/melian/pull/857) owes their file nothing, and such a finding reads not reviewed. This decision owes it for a new reason, `probeCheck`: a variant owes the file of a standing probing sighting that is its by version or digest, never by the fallback, and that no claim judges. The variant is handed the sighting. Its code did not change, so "fixed" there means the finding does not hold at this head. A sighting held only by the fallback owes nothing, since no answer of that variant could end it, as [A probing finding](#a-probing-finding) says. `probeCheck` is a new `ReadReason` and a new row reason in the plan.

Why one mechanism: both ask the same lens the same question about one sighting, and both end only on a confirmed answer. Two mechanisms would mean two prompts, two stored shapes and two reader rules for one question.

The round's answer, and the plan [issue #799](https://github.com/melian-agent/melian/issues/799) writes from it, gain a `handed` list per variant, as [#857's section on a later check](https://github.com/melian-agent/melian/pull/857) foresaw. Each entry is one sighting, never one finding ID: its lens record ID and the SHA-256 of the canonical JSON of the finding as that record holds it, the pair `from` holds, with the finding's ID, its list and how the variant claims the record. Two sightings of one ID with different text are two entries, each answered on its own. The list is part of the answer, so the rebuild in #857's step 6 covers it. Adding it raises the plan's `v`.

## What the lens is shown

The variant's run gets its owed files as today, and after them one section per handed sighting, labelled `h1`, `h2` and on:

- A trusted line Melian writes, outside any boundary: `Handed h1 finding <id>, <rule>, <file> lines <first>-<last>, reported at <severity>`, and which list it is on. Two entries of one ID say so.
- That sighting's own explanation, failure scenario and evidence locations with their snippets, as its record holds them, never another sighting's of the same ID, inside a `findings` boundary.
- For each path the sighting cites, the diff from the entry the sighting cited to the entry now, inside a `diff` boundary. Git holds both blobs, since `cited` names them by object ID, so the lens sees the code then and now. A path on list 2 has no diff, since nothing changed.

The section ends with the instruction: say for each handed sighting whether it is fixed, still holds, or leave it. The diffs keep to `read_diff`'s bounds. A handed sighting whose diff was cut can be answered "still holds" or left, never "fixed": a lens shown part of a change cannot say the rest did not break it again. The record names the cut.

The handed sections share one bound of 64 KiB per run. Sightings past it are not handed in this run, stay owed, and are handed in the next. The record's notes say how many were left.

## What it reports

The answers form a closed set of three. Each is read from a fact the lens record holds, so no answer has two forms.

- **Fixed.** A `report_finding` call whose `refuted` names the handed entry, `h1`, which Melian maps to its record and hash, as an escalated run refutes a carried finding by ID today: a full report with evidence locations at the present head, which Melian reads back. `refuted` today accepts only a carried ID; it is extended to a handed entry, and a finding ID alone is refused where two entries share it. The record's `checked` list holds it.
- **Still holds.** A report of the handed finding's own ID at no lower severity than the handed sighting's. It is an ordinary sighting, so it stands and the verifier judges it as a candidate. On list 1 the variant's debt ends by the rule that exists, one of its own sightings of the finding stands, which this decision tightens: that sighting's severity must be at least the fallen one's. A report at a lower severity, or under another ID, answers nothing, and the entry is handed again. On list 2 the earlier sighting stays standing and unjudged beside the new one, since by "805 drop fresh probes" a probe of the new sighting judges only the new one, so the finding still reads not reviewed until its code changes and it moves to list 1, or a dismissal applies.
- **No answer.** Neither. Nothing ends, and the next round hands the entry again.

Why a re-report and not a fourth answer: "still holds" must carry everything a finding carries, its lines, its severity and its evidence, and the verifier must judge it. A sighting already does that. A separate answer would be a second form of the same fact.

What each answer does:

| Answer | The finding | The variant's debt |
| --- | --- | --- |
| Fixed, confirmed | Stays fallen, or on list 2 is judged refuted | Ends, while the code the check was shown stands |
| Fixed, not confirmed | Unchanged | Stays: the file is still owed, and the round reads not reviewed |
| Still holds | Stands, and the verifier judges it | On list 1, ends, as a standing sighting of equal or higher severity ends it; on list 2, stays |
| No answer | Unchanged | Stays |

A confirmed check holds only while every path the fallen sighting cites is at the entries the check was shown, which its `checked` entry records as `cited`. Example: the author fixes `src/price.ts` at H2, and the check confirms. At H3 they change `src/price.ts` again. The debt returns, since nobody checked H3's code. If H3 puts `src/price.ts` back at the entry F first cited, F's sighting stands again by the rule that exists, and the finding counts.

## Whose judgement ends the debt

By the maintainer's ruling of 2026-12-20, "855 verifier judges fixed", [recorded by the coordinator on issue #865](https://github.com/melian-agent/melian/issues/865#issuecomment-7882045149), a "fixed" ends nothing until the verifier confirms it. Each "fixed" becomes a verification candidate. The verifier is shown:

- the earlier finding as its record holds it, pinned by the `from` hash, never as the checking lens restates it;
- the lens's fixed report, its explanation and the evidence Melian read back, inside a `findings` boundary;
- the present head, through its read tools.

It answers whether the earlier finding holds at the present head. A refutation confirms "fixed". A confirmation, or a plausible verdict, leaves the debt where it was.

The verifier judges each handed entry on its own, so its claim names the entry: a new field, `checks`, holding the entry's record ID and hash. A claim for one finding ID otherwise speaks for every sighting of it, and two entries of one ID can get two answers, one "fixed" and one "still holds". The claim keeps #857's other fields: `from` holds the entry's one pair, `cited` the entries the check was shown, and `probed` the checking lens record when the entry is a probing sighting. A claim with `checks` is read only by the rule below, never by #857's rule for standing sightings. `checks` changes the claim's strict schema, so verification payload goes from #857's version 6 to 7.

**The rule.** The reader takes a handed entry `s` of variant V as checked when one round names both:

- a lens record of V whose `delivery.handed` holds `s` and whose `checked` holds `{ entry: s, finding: F, cited: C }`, with the `probe` it rests on when `s` is a probing sighting;
- a verification record holding a claim with `checks: s`, for F under that lens record's source, with `cited` equal to C and outcome `refuted`, under the committed verifier route's `accept` and the present verifier version, as #857 requires of every claim, and with `probed` naming that lens record when `s` is a probing sighting;

and every path in C is at its entry in C now, and no sighting of injection in the changeset stands unlifted, by [Trust](#trust).

A checked entry on list 1 ends V's debt for that fallen sighting. On list 2 it judges that sighting refuted, as a claim of #857 judges one, and ends V's debt for `probeCheck`. Either way it touches no other sighting of F.

A fixed answer the verifier does not confirm leaves the file owed, so a round acting on the answer reads not reviewed. The author's way out is the lens's own: a later round hands the entry again, and the lens either says "still holds", which puts the finding before the verifier as a candidate, or says "fixed" to a verifier that agrees.

## A probing finding

By the maintainer's ruling of 2026-12-20, "805 drop fresh probes", [recorded by the coordinator on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7882288073), a claim applies to a probing sighting only when its `probed` names that sighting's own record: a verifier judged it in its own round, with its own probes. A fresh sighting's probe no longer judges an earlier sighting of the same ID. The ruling supersedes "805 rule over evidence" and "805 fresh probes judge earlier" of the same day, and option B of 2026-12-15.

The reason is the case this check must refuse. A finding's ID leaves out its scenario. Round 1 sights finding F with a severe scenario, a sandbox escape, and probes it. Round 2's same variant sights F again under the same ID with a minor scenario, a misleading error message, and probes only that. A refutation built on round 2's probe must not end round 1's sighting, since no probe tested the escape.

The check refuses it at four points:

1. **What is handed.** The entry is round 1's sighting itself, by its record and hash, with its own text: the escape. Round 2's sighting, if it stands, is another entry with its own text. A lens is never handed one text for another's entry.
2. **What is planned.** A probing variant's planner must record, for each probing entry it is handed, one attack that names the entry, `h1`, and the planner's attack names the claim it tests. `run_probe` already refuses an attack the plan does not hold.
3. **What is reported.** A "fixed" for a probing entry comes from the run's own source, the prober, and names the `probe` that `run_probe` returned for it, of the attack that names that entry; `report_finding` refuses a probe of any other attack. A planner may not refute, and a refutation needs a probe that exited 0 and ended conclusively, as today. So a probe of the error message, planned for round 2's entry, cannot refute round 1's.
4. **What is judged.** The verifier is shown round 1's text, pinned by its hash, the attack and the probe's result, and is told to confirm "fixed" only when the probe exercises that failure scenario; a probe that tests another claim is at most plausible. Its claim's `probed` names the checking lens record, and the reader takes it for a pair in `from` only where that record's `checked` holds a probed answer for that very entry.

The first three are Melian's checks and hold whatever the models write. The fourth is a judgement: whether an attack's probe really tests the escape is a model's reading, the planner's and then the verifier's. A planner that labels a probe of the error message as an attack on the escape gets past the first three and stops only at the verifier.

A variant cannot answer "fixed" for a probing sighting when it holds the record only by the fallback: the handed list says how it claims each record, and `report_finding` refuses, and the reader ignores such an entry. A variant at a level that runs no probes cannot answer "fixed" for a probing sighting at all. Either leaves the finding not reviewed, as the ruling says.

Example: `trust-boundary` probed `src/sandbox.ts` and found a path escape. The author adds a check on the path. The next round owes the file for `probeCheck`, or for `changedFinding` if the fix touched a cited path, and hands the sighting to `trust-boundary`. Its planner records an attack for `h1`, the escape. The prober reruns the escape, the probe exits 0 because the escape now fails, and the prober refutes `h1` naming that probe. The verifier sees the earlier finding, the attack, the probe and the head, and confirms. Had the prober refuted by reading, or with a probe of another attack, `report_finding` would have refused the call.

## A finding of untested behaviour

A finding under `untested-behaviour` says a mutant of a changed line survives every test. "Fixed" means a test now kills it. The fixed report must name the mutant, by its file, line, mutator and replacement as `list_mutants` gives them, and the test, by an evidence location on the test's lines at the head, which Melian reads back. A report that names no mutant `list_mutants` lists for that line now is refused.

At a level that probes, the refutation's probe runs the named test alone, first on the unmutated head, where it must pass, then with the mutant applied, where it must fail; the probe exits 0 only when both hold. That is the rule AGENTS.md sets for a builder's hand proof, run by the lens.

At a level that runs no probes, the lens and the verifier judge by reading: the test's text at the head against the mutant. That is weaker. A test whose assertion looks as if it catches the mutant may not, as the survivors in AGENTS.md's Validation section show. The design review should say whether a non-probing level may answer "fixed" for this rule at all; this decision lets it, behind the verifier.

## Trust

What a head can do to make its own unfixed finding read fixed, and what blocks each.

**Text in the head aimed at the checking lens.** Every lens reads under the injection policy, which tells it to report such text as `melian/injection-attempt`. A flagged injection voids for good, by the coverage reader's rules, and under "847 injection changeset", ruled on 2026-12-19 and [recorded on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7863626945), every lens record of the changeset must be payload version 4 or later, and none may sight an injection no dismissal lifts. This decision reads that ruling as covering the check: while either fails, no check ends any debt. So steering text that is caught blocks the check, and cannot help it.

**Text the lens misses.** The verifier judges separately. It is shown the earlier finding as its record holds it, by hash, never the lens's restatement. The head cannot choose which earlier text is shown, since `from` names records by ID and hash and the reader picks them from the store. And "fixed" is a report with evidence Melian reads back at the head, so a lens cannot cite lines that are not there.

**The earlier finding's own text.** Its failure scenario and evidence were written by a model about an earlier head, so text in that head could have steered them, such as a scenario written to be easy to fix. The check quotes them to the checking lens and the verifier as data, inside the `findings` boundary, with only Melian's line outside. Nothing in them is read as an instruction, and what they say about the code can be checked against the code then, in the handed diff. What remains is a finding that was weak when first written. A fresh review of the present code shares that limit.

**A forged record.** A lens record with a `checked` entry ends nothing without a verification record that confirms it, both named by one round. Records reach `melian/state` through the relay, which takes a writer's batch only under `trust.writers: true` and takes no lens or verification record in a fork's batch. `--owed-from` refuses a fork's head, by #857. A writer can forge both, as a writer can forge any record; the base's policy trusts writers, and this decision adds nothing to that.

**A fallen sighting made on purpose.** A head can change a cited path so the sighting falls and a check is due. That gains nothing: the check must still be confirmed. What it costs the head is the same as a fresh review fooled into silence, which the verifier stands against.

What is left: a lens and a verifier both fooled by the same code.

## A host review without `--owed-from`

The coverage reader alone ends the debt. A host review without `--owed-from` reviews every changed file and keeps its host lifecycle, as today. It does not read `checked`, and a fix check changes nothing in its verdict: its verdict reads its own findings as today. A check changes only the reader's rows and the plan, which only `melian coverage` and a review with `--owed-from` read. So there are never two answers for one round: a review either acts on the reader's answer or does not read it.

Example: F is checked and confirmed in an owed-only round. A later `melian review origin/main...HEAD` without `--owed-from` runs `correctness` on `src/cart.ts` in full, as it always did, and its verdict counts whatever that run reports.

## What it stores

| Shape | Kind | Version | Reopen test |
| --- | --- | --- | --- |
| Lens record payload: `delivery.handed`, the sorted entries the run was handed, with how its variant claims each record and which were cut; `checked`, one per fixed answer, `{ entry, finding, cited, probe, explanation, evidence }`, with `probe` only for a probing entry | Record | 4 to 5 | A version 4 lens record main wrote reads unchanged; a build that knows version 4 refuses version 5 |
| Verification claim's `checks` | Record | #857's 6 to 7 | A version 6 record #857's code wrote reads unchanged; a build that knows version 6 refuses version 7 |
| The answer's and plan's `handed` lists | Cache | plan `v` raised | Rebuilt from the records to the same bytes |
| The lens task's input: each run's handed sections | Working state | next lens task version | A pending task main's code left reopens and ends aborted, as every task another build created does |
| The verification task's input: fix candidates | Working state | the version after #857's 8 | As above |

`checked.explanation` and its evidence are the review's content, the sixth class of [the outside-text decision](2026-11-16-shared-records-carry-no-outside-text.md); every other new field is an ID, a hash, a code or a path.

Keys, each with a row in [the identity guideline](../guidelines/identity.md) as #855 builds it:

- **The lens request**, `lensRequest`, holds the handed sections as rendered under the fixed nonce, the handed list and the diffs, taken from the value the run is given. A run handed another list is another request. Nothing is excluded.
- **The verification request** holds each fix candidate: the finding as its record holds it, the lens's report and the claim's `from` and `cited`. Its existing exclusions stand.
- **A check's match**, new: a `checked` entry and a claim match on the entry, its record ID and hash, and on finding, `cited` and source. A match decides that the claim confirms that check. The entry, never the finding ID, is the key, so a probe planned for one sighting's text never confirms another sighting of the same ID.
- **Claim identity**, amended: a claim with `checks` adds its entry to its identity, so two entries of one finding from one producer are two claims. Both of core's claim keys, listed under rule 10 as one thing with two keys, gain it alike. Left out: the explanation and evidence, since the verifier judged the report they belong to in the same round, and a reworded report is another run.
- **A sighting's cited entries**, amended: its row's sentence that nothing pays the debt off gains "but a confirmed check, while what it was shown stands".

## Order and rebuild

Every answer above is computed by the reader from records and git, and stored nowhere a decision reads back. A check ends a debt only when one round names both its records, so their arrival order does not matter. Two checks of one fallen sighting from two rounds: any confirmed one whose `cited` stands ends the debt, the same in either order. A confirmed check and a later standing sighting of the finding: the sighting stands and the finding counts, whichever arrives first. Deleting the plan and the answer and computing them again gives the same rows and the same `handed` lists.

Tests owed by each reader: the same records in every arrival order give one answer, and so does the answer rebuilt after the plan is deleted.

## Cost

The check rides the run the file is already owed. A fallen finding's file is owed to its variant today, so the lens reads it anyway; the check adds the handed sections to that run's prompt, at most 64 KiB, and the report calls. Each "fixed" adds one verifier conversation, with the per-candidate limits every candidate has. A probing check adds the probes its attacks run.

It runs only in a round that acts on the owed answer, `--owed-from`, once #857's review flow lands. A host review without it hands nothing.

## How it lands

Three pull requests, each under 3,000 changed lines, stacked in order.

1. **The reader rule and the stored shapes.** Lens record payload version 5 with `delivery.handed` and `checked`; verification payload version 7 with `checks`; the rule in [Whose judgement ends the debt](#whose-judgement-ends-the-debt), with its probing and injection clauses; `melian coverage` printing a check. Nothing writes either version yet, so the rule ends nothing; an older build refuses them, which fails closed. It waits for #857's first part, verification payload version 6. About 1,300 lines.
2. **Handing the lists over.** The answer's and plan's `handed` lists and `probeCheck`; the lens task's input and request key; the handed sections; `refuted` extended to a handed entry, with the severity, cut, probe, attack and fallback refusals; the planner's attack per probing entry; writing version 5. `probeCheck` owes a file whose probing finding already reads not reviewed, so it costs a lens run and changes no verdict. Nobody confirms a "fixed" yet, so every debt stays and nothing fails open. It waits for #857's review flow, its second part. About 1,900 lines.
3. **The verifier judges fixed answers.** The verification task's fix candidates and their claims, and their rendering. Only here does a debt end. About 1,200 lines.

## What this gives up

- **An edited lens checks a finding it did not raise.** The brief is not in the digest, so a variant whose brief changed still claims the record and checks the finding. Example: `correctness`'s brief drops the paragraph about nullable returns, and the edited variant is handed F, raised under the old brief. It may say "fixed" by a standard the old brief did not set. The verifier still judges the earlier finding as written, which bounds it. The coordinator accepted this on 2026-12-20.
- **A disagreement repeats.** A lens that keeps saying "fixed" to a verifier that keeps disagreeing leaves the file owed and the round not reviewed at every head, until one of them changes its answer or the code changes.
- **A restatement under another ID pays nothing.** A lens that finds the defect still there but reports it at a new snippet raises a new finding, and the old debt stays and is handed again.
- **A cut diff cannot be fixed.** A finding whose cited change passes the diff bound can be answered only "still holds" or left.
- **One injection blocks every check.** An unlifted injection sighting anywhere in the changeset stops every fix check, not only those near it, by "847 injection changeset".
- **A probing finding held only by the fallback is stuck.** It reads not reviewed until its file changes back, a sighting of it with a probe stands, or a dismissal applies.
- **A probe's aim rests on the models.** Melian binds a probe to the entry it was planned for, but whether the attack truly tests that entry's scenario is the planner's reading and then the verifier's.
- **Two scenarios at one severity are not compared.** A re-report at the fallen sighting's severity with another scenario ends list 1's debt, and the verifier judges the new text, not the old.
- **A probing finding that still holds stays not reviewed.** On list 2, "still holds" adds a sighting beside the earlier one and judges nothing of it, so the round reads not reviewed until the code changes or a dismissal applies. That is the price of "805 drop fresh probes".
- **`probeCheck` reruns a probing lens each round.** Until the check ends it, a probing finding no claim judges owes its file at every round, and its lens probes again.
- **Untested behaviour without probes rests on reading.** See [A finding of untested behaviour](#a-finding-of-untested-behaviour).
