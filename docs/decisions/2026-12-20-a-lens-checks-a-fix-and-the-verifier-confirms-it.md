# A lens checks a fix, and the verifier confirms it

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), how a lens variant's debt for a fallen sighting ends
Amends: [a fixed finding stays owed until a revert](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), the check it leaves to issue #855

Status: the design for [issue #855](https://github.com/melian-agent/melian/issues/855), written for [issue #865](https://github.com/melian-agent/melian/issues/865). The coordinator agreed its approach on 2026-12-20, in a message to the builder's session; that is not a ruling. Each paragraph that rests on a ruling of the maintainer's names it. That the verifier judges every "fixed" is his, "855 verifier judges fixed" of 2026-12-20, [recorded by the coordinator on issue #865](https://github.com/melian-agent/melian/issues/865#issuecomment-7882045149).

Choice: a round hands each lens variant the findings it owes a check for. The variant answers each with one of three things: fixed, still holds, or no answer. "Fixed" is a refutation by the handed finding's ID, with evidence Melian reads back at the present head. The verifier then judges it against the earlier finding as its record holds it. Only a confirmed "fixed" ends the variant's debt, and only while the code it was shown stands. A probing finding's "fixed" must rest on a probe of its own. Silence still ends nothing.

## Problem

A sighting falls once any path it cites changes. Its lens variant then owes the finding's file for `changedFinding`, and since [the decision of 2026-12-20](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md) nothing pays that debt off while the file is in the change.

Example: `correctness` sights finding F on `src/cart.ts`, citing `src/price.ts`, where `total()` can return `undefined`. The author makes `total()` return `0` instead. F's sighting falls, and every later round owes `src/cart.ts` to `correctness`. A read that finds nothing clears nothing, by the maintainer's ruling "847 narrow to revert" of 2026-12-19. A round that acts on the owed answer, as [pull request #857](https://github.com/melian-agent/melian/pull/857) builds it, therefore reads not reviewed at every later head.

The maintainer asked on 2026-12-19, in the coordinator's session, for the lens "to review the fix to clear it, not just silence". This decision says how.

It serves three rulings:

- "847 remove payoff", 2026-12-20: a fixed finding's file stays owed until its lens sights the finding again or this check exists. The check is the second way out.
- "805 lean on 855", 2026-12-20: a probing finding that no verifier can judge reads not reviewed until this check exists. The check hands that finding to its lens too, by the same mechanism.
- "847 narrow to revert" and "847 injection changeset", 2026-12-19: silence pays nothing, and an injection flag blocks. "Fixed" is a report, never silence, and an unlifted injection anywhere in the changeset blocks every check.

## Who checks

Each lens variant clears its own debt. A variant owes a check for a finding when the reader gives it the debt: a fallen sighting that is the variant's, with none of its own sightings of the finding standing. A sighting is the variant's by [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md): its record names the variant's version, else the variant's digest at the file. A record that names no present variant falls back to every variant of its name, so each of them owes the check and each answers for itself.

Why each variant: a debt belongs to one variant, so its payment must too. Example: `src/cart.ts` moved from `api/` to `web/`, and both folders define `correctness`. The record names `api`'s version. Only `api`'s variant owes the check, and `web`'s answer would pay nothing.

**A lens that was edited.** An edit to a lens's brief changes its version, not its digest, so the edited variant still claims the record by digest and checks the finding. An edit that changes the file's digest too, such as a new band, leaves the record to the fallback, and every variant of the name checks it. A probing finding is the exception: the fallback never counts for it, as [A probing finding](#a-probing-finding) says.

**A lens that has left the policy.** Its finding is gone, by [pull request #857](https://github.com/melian-agent/melian/pull/857)'s rule: no present variant applies to its file, so the finding neither stands nor owes anything, and nothing is handed.

## Two lists, one mechanism

A variant is handed two kinds of finding, by one mechanism:

1. **Fallen sightings.** The debt for `changedFinding` above.
2. **Standing probing sightings no claim judges.** [Pull request #857](https://github.com/melian-agent/melian/pull/857) owes their file again for `probedFinding`, so the lens reruns with probes. Its code did not change, so "fixed" there means the finding does not hold at this head.

Why one mechanism: both ask the same lens the same question about one finding, and both end only on a confirmed answer. Two mechanisms would mean two prompts, two stored shapes and two reader rules for one question.

The round's answer, and the plan [issue #799](https://github.com/melian-agent/melian/issues/799) writes from it, gain a `handed` list per variant, as [#857's section on a later check](https://github.com/melian-agent/melian/pull/857) foresaw. Each entry names the finding's ID, its list, and the pairs `from` would hold: each sighting's lens record ID and the SHA-256 of the canonical JSON of the finding as that record holds it. The list is part of the answer, so the rebuild in #857's step 6 covers it. Adding it raises the plan's `v`.

## What the lens is shown

The variant's run gets its owed files as today, and after them one section per handed finding:

- A trusted line Melian writes, outside any boundary: `Handed h1 finding <id>, <rule>, <file> lines <first>-<last>, reported at <severity>`, and which list it is on.
- The finding's explanation, failure scenario and evidence locations with their snippets, as the earlier record holds them, inside a `findings` boundary.
- For each path the sighting cites, the diff from the entry the sighting cited to the entry now, inside a `diff` boundary. Git holds both blobs, since `cited` names them by object ID, so the lens sees the code then and now. A path on list 2 has no diff, since nothing changed.

The section ends with the instruction: say for each handed finding whether it is fixed, still holds, or leave it. The diffs keep to `read_diff`'s bounds. A handed finding whose diff was cut can be answered "still holds" or left, never "fixed": a lens shown part of a change cannot say the rest did not break it again. The record names the cut.

The handed sections share one bound of 64 KiB per run. Findings past it are not handed in this run, stay owed, and are handed in the next. The record's notes say how many were left.

## What it reports

The answers form a closed set of three. Each is read from a fact the lens record holds, so no answer has two forms.

- **Fixed.** A `report_finding` call whose `refuted` names the handed finding's ID, as an escalated run refutes a carried finding today: a full report with evidence locations at the present head, which Melian reads back. `refuted` today accepts only a carried ID; it is extended to a handed one. The record's `checked` list holds it.
- **Still holds.** A report of the handed finding's own ID. It is an ordinary sighting, so it stands, the verifier judges it as a candidate, and the variant's debt ends by the rule that exists: one of its own sightings of the finding stands. A report under another ID is a new finding and answers nothing.
- **No answer.** Neither. Nothing ends, and the next round hands the finding again.

Why a re-report and not a fourth answer: "still holds" must carry everything a finding carries, its lines, its severity and its evidence, and the verifier must judge it. A sighting already does that. A separate answer would be a second form of the same fact.

What each answer does:

| Answer | The finding | The variant's debt |
| --- | --- | --- |
| Fixed, confirmed | Stays fallen, or on list 2 is judged refuted | Ends, while the code the check was shown stands |
| Fixed, not confirmed | Unchanged | Stays: the file is still owed, and the round reads not reviewed |
| Still holds | Stands, and the verifier judges it | Ends, as any standing sighting ends it |
| No answer | Unchanged | Stays |

A confirmed check holds only while every path the fallen sighting cites is at the entries the check was shown, which its `checked` entry records as `cited`. Example: the author fixes `src/price.ts` at H2, and the check confirms. At H3 they change `src/price.ts` again. The debt returns, since nobody checked H3's code. If H3 puts `src/price.ts` back at the entry F first cited, F's sighting stands again by the rule that exists, and the finding counts.

## Whose judgement ends the debt

By the maintainer's ruling of 2026-12-20, "855 verifier judges fixed", [recorded by the coordinator on issue #865](https://github.com/melian-agent/melian/issues/865#issuecomment-7882045149), a "fixed" ends nothing until the verifier confirms it. Each "fixed" becomes a verification candidate. The verifier is shown:

- the earlier finding as its record holds it, pinned by the `from` hash, never as the checking lens restates it;
- the lens's fixed report, its explanation and the evidence Melian read back, inside a `findings` boundary;
- the present head, through its read tools.

It answers whether the earlier finding holds at the present head. A refutation confirms "fixed". A confirmation, or a plausible verdict, leaves the debt where it was.

The claim takes [pull request #857](https://github.com/melian-agent/melian/pull/857)'s verification payload version 6, unchanged. Its `from` names the fallen sightings the lens was handed, its `cited` the entries the check was shown, and on list 2 its `probed` the probe the check rests on. For a fallen sighting, `from` cannot equal the finding's standing sightings, so #857's rule applies the claim to no standing sighting; only the rule below reads it.

Why a verifier: "fixed" ends a finding without a person reading it, so it needs the same second judgement any finding gets. A lens alone can be talked out of its own finding by the code it was asked about. The cost is one verifier conversation per "fixed". The maintainer weighed that against the lens's word alone, with which one fooled model clears a real finding, and chose the verifier.

**The rule.** The reader ends variant V's debt for finding F's fallen sightings P when one round names both:

- a lens record of V whose `delivery.handed` holds P and whose `checked` holds `{ finding: F, from: P, cited: C }`;
- a verification record whose claim for F, under that lens record's source, has `from` equal to P, `cited` equal to C and outcome `refuted`, under the committed verifier route's `accept` and the present verifier version, as #857 requires of every claim;

and every path in C is at its entry in C now, and no sighting of injection in the changeset stands unlifted, by [Trust](#trust).

A fixed answer the verifier does not confirm leaves the file owed, so a round acting on the answer reads not reviewed. The author's way out is the lens's own: a later round hands the finding again, and the lens either says "still holds", which puts the finding before the verifier as a candidate, or says "fixed" to a verifier that agrees.

## A probing finding

By the maintainer's ruling of 2026-12-20, "805 rule over evidence", [recorded on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7881980173), a judgement ends a probing sighting only when its verifier was shown a fresh sighting of the same finding, from the run's own source, carrying its own probe result, from a variant that claims the earlier record by version or digest, never by the fallback.

A "fixed" for a probing sighting fits that rule as written. It is a report, through `report_finding`, of the handed finding's ID, and so of the same finding. It must:

- come from the run's own source, the prober. A planner may not refute today, and that stays;
- name the `probe` that `run_probe` returned for it, as a probing sighting must. A refutation already needs a probe that exited 0 and ended conclusively, and that stays. So the report carries its own probe result in the ruling's sense;
- rest on a probe of an attack the plan holds for that finding. When a probing variant is handed a probing finding, its planner must record one attack naming the finding's ID, and `report_finding` refuses a refutation whose probe belongs to another attack;
- come from a variant that claims the earlier record by version or digest. The handed list names how the variant claims each record, and a variant that holds it only by the fallback cannot answer "fixed": `report_finding` refuses, and the reader ignores such an entry;
- be shown, with its probe result, to the verifier, whose claim names the checking lens record in `probed`.

A variant at a level that runs no probes cannot answer "fixed" for a probing finding at all. On list 2, "still holds" is a fresh sighting carrying its own probe result, which makes the finding a candidate by #857's first path. Anything else leaves the finding not reviewed, as the ruling says.

Example: `trust-boundary` probed `src/sandbox.ts` and found a path escape. The author adds a check on the path. The next round hands the finding to `trust-boundary`'s prober, whose plan holds an attack for it. The prober reruns the escape, the probe exits 0 because the escape now fails, and the prober refutes the finding naming that probe. The verifier sees the earlier finding, the new probe and the head, and confirms. Had the prober refuted by reading, `report_finding` would have refused the call.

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
| Lens record payload: `delivery.handed`, the sorted pairs the run was handed, with how its variant claims each record and which were cut; `checked`, one entry per fixed answer, `{ finding, from, cited, explanation, evidence }` | Record | 4 to 5 | A version 4 lens record main wrote reads unchanged; a build that knows version 4 refuses version 5 |
| Verification claim of a check | Record | #857's 6, unchanged | #857's |
| The answer's and plan's `handed` lists | Cache | plan `v` raised | Rebuilt from the records to the same bytes |
| The lens task's input: each run's handed sections | Working state | next lens task version | A pending task main's code left reopens and ends aborted, as every task another build created does |
| The verification task's input: fix candidates | Working state | the version after #857's 8 | As above |

`checked.explanation` and its evidence are the review's content, the sixth class of [the outside-text decision](2026-11-16-shared-records-carry-no-outside-text.md); every other new field is an ID, a hash, a code or a path.

Keys, each with a row in [the identity guideline](../guidelines/identity.md) as #855 builds it:

- **The lens request**, `lensRequest`, holds the handed sections as rendered under the fixed nonce, the handed list and the diffs, taken from the value the run is given. A run handed another list is another request. Nothing is excluded.
- **The verification request** holds each fix candidate: the finding as its record holds it, the lens's report and the claim's `from` and `cited`. Its existing exclusions stand.
- **A check's match**, new: a `checked` entry and a claim match on finding, `from`, `cited` and source. A match decides that the claim confirms that check. Left out: the explanation and evidence, since the verifier judged the report they belong to in the same round, and a reworded report is another run.
- **A sighting's cited entries**, amended: its row's sentence that nothing pays the debt off gains "but a confirmed check, while what it was shown stands".

## Order and rebuild

Every answer above is computed by the reader from records and git, and stored nowhere a decision reads back. A check ends a debt only when one round names both its records, so their arrival order does not matter. Two checks of one fallen sighting from two rounds: any confirmed one whose `cited` stands ends the debt, the same in either order. A confirmed check and a later standing sighting of the finding: the sighting stands and the finding counts, whichever arrives first. Deleting the plan and the answer and computing them again gives the same rows and the same `handed` lists.

Tests owed by each reader: the same records in every arrival order give one answer, and so does the answer rebuilt after the plan is deleted.

## Cost

The check rides the run the file is already owed. A fallen finding's file is owed to its variant today, so the lens reads it anyway; the check adds the handed sections to that run's prompt, at most 64 KiB, and the report calls. Each "fixed" adds one verifier conversation, with the per-candidate limits every candidate has. A probing check adds the probes its attacks run.

It runs only in a round that acts on the owed answer, `--owed-from`, once #857's review flow lands. A host review without it hands nothing.

## How it lands

Three pull requests, each under 3,000 changed lines, stacked in order.

1. **The reader rule and the stored shape.** Lens record payload version 5 with `delivery.handed` and `checked`; the rule in [Whose judgement ends the debt](#whose-judgement-ends-the-debt), with its probing and injection clauses; `melian coverage` printing a check. Nothing writes version 5 yet, so the rule ends nothing; an older build refuses a version 5 record, which fails closed. It waits for #857's first part, verification payload version 6. About 1,200 lines.
2. **Handing the lists over.** The answer's and plan's `handed` lists; the lens task's input and request key; the handed sections; `refuted` extended to a handed ID, with the cut, probe, attack and fallback refusals; the planner's attack per probing finding; writing version 5. Nobody confirms a "fixed" yet, so every debt stays and nothing fails open. It waits for #857's review flow, its second part. About 1,800 lines.
3. **The verifier judges fixed answers.** The verification task's fix candidates and their claims, and their rendering. Only here does a debt end. About 1,200 lines.

## What this gives up

- **An edited lens checks a finding it did not raise.** The brief is not in the digest, so a variant whose brief changed still claims the record and checks the finding. Example: `correctness`'s brief drops the paragraph about nullable returns, and the edited variant is handed F, raised under the old brief. It may say "fixed" by a standard the old brief did not set. The verifier still judges the earlier finding as written, which bounds it. The coordinator accepted this on 2026-12-20.
- **A disagreement repeats.** A lens that keeps saying "fixed" to a verifier that keeps disagreeing leaves the file owed and the round not reviewed at every head, until one of them changes its answer or the code changes.
- **A restatement under another ID pays nothing.** A lens that finds the defect still there but reports it at a new snippet raises a new finding, and the old debt stays and is handed again.
- **A cut diff cannot be fixed.** A finding whose cited change passes the diff bound can be answered only "still holds" or left.
- **One injection blocks every check.** An unlifted injection sighting anywhere in the changeset stops every fix check, not only those near it, by "847 injection changeset".
- **A probing finding held only by the fallback is stuck.** It reads not reviewed until its file changes back, a sighting of it with a probe stands, or a dismissal applies.
- **Untested behaviour without probes rests on reading.** See [A finding of untested behaviour](#a-finding-of-untested-behaviour).
