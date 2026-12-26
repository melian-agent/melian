# A lens checks a fix, and the verifier confirms it

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), how a lens variant's debt for a fallen sighting ends
Amends: [a fixed finding stays owed until a revert](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), the check it leaves to [issue #855](https://github.com/melian-agent/melian/issues/855)

Status: the design for [issue #855](https://github.com/melian-agent/melian/issues/855), written for [issue #865](https://github.com/melian-agent/melian/issues/865). The coordinator agreed its approach on 2026-12-20, in a message to the builder's session; that is not a ruling. Each paragraph that rests on a ruling of the maintainer's names it. That the verifier judges every "fixed" is his, "855 verifier judges fixed" of 2026-12-20, [recorded by the coordinator on issue #865](https://github.com/melian-agent/melian/issues/865#issuecomment-7882045149). That a probing finding is ended only by its own probes, or by this check, is his "805 drop fresh probes" of 2026-12-20, [recorded by the coordinator on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7882288073). Revised after [an independent design review](https://github.com/melian-agent/melian/pull/868#issuecomment-7882681259). Three rulings of 2026-12-21 settle what the first round left open: "855 refuted resight keeps debt" in [a refuted re-report](#a-refuted-re-report), "855 untested by reading" in [untested behaviour](#a-finding-of-untested-behaviour), and "805 dismiss a fallen sighting" in [who checks](#who-checks).

Choice: a round hands each lens variant the sightings it owes a check for, each with the earlier finding's own text. The variant answers each with one of three things: fixed, still holds, or no answer. "Fixed" is a refutation of that handed sighting, with evidence Melian reads back at the present head. The verifier then judges it against the earlier finding as its record holds it. Only a confirmed "fixed" ends the variant's debt, and only while every file the check rests on stays as it was shown. A probing sighting's "fixed" must rest on a probe the lens planned against that sighting's own claim. Silence still ends nothing.

## Problem

A sighting falls once any path it cites changes. Its lens variant then owes the finding's file for `changedFinding`, and since [the decision of 2026-12-20](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md) nothing pays that debt off while the file is in the change.

Example: `correctness` sights finding F on `src/cart.ts`, citing `src/price.ts`, where `total()` can return `undefined`. The author makes `total()` return `0` instead. F's sighting falls, and every later round owes `src/cart.ts` to `correctness`. A read that finds nothing clears nothing, by the maintainer's ruling "847 narrow to revert" of 2026-12-20. A round that acts on the owed answer, as [pull request #857](https://github.com/melian-agent/melian/pull/857) builds it, therefore reads not reviewed at every later head.

The maintainer asked on 2026-12-19, in the coordinator's session, for the lens "to review the fix to clear it, not just silence". This decision says how.

It serves these rulings:

- "847 remove payoff", 2026-12-20: no revert rule clears a finding, and a fixed finding's file stays owed until a dismissal or the lens's own check. Under the coverage reader's rule 6, the coordinator's tightening, which [the decision of 2026-12-20](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md) keeps, the debt also ends when one of the variant's own sightings of the finding stands again. The check is the way out the ruling left.
- "805 lean on 855" and "805 drop fresh probes", 2026-12-20: a probing finding that no verifier can judge reads not reviewed until its file changes, a dismissal applies, or this check ends it. A fresh probe of the same finding ID no longer ends it, since the ID leaves out the scenario. The check owes that finding's file to its lens, hands it the earlier sighting's own text, and lets only a probe planned against that text end it.
- "847 narrow to revert", 2026-12-20, and "847 injection changeset", 2026-12-19: silence pays nothing, and an injection flag blocks. "Fixed" is a report, never silence, and an injection flag anywhere in the changeset blocks every check, as [Trust](#trust) says in the ruling's words.

## Who checks

Each lens variant clears its own debt. A variant owes a check for a sighting when the reader gives it the debt. That is a fallen sighting that is the variant's, with none of its own sightings of the finding standing at that severity or higher. Or it is a standing probing sighting owed for `probeCheck`, below. A sighting is the variant's by [the variant decision](2026-12-16-a-sighting-belongs-to-one-lens-variant.md): its record names the variant's version, else the variant's digest at the file. A record that names no present variant falls back to every variant of its name, so each of them owes the check and each answers for itself.

Why each variant: a debt belongs to one variant, so its payment must too. Example: `src/cart.ts` moved from `api/` to `web/`, and both folders define `correctness`. The record names `api`'s version. Only `api`'s variant owes the check, and `web`'s answer would pay nothing.

**A lens that was edited.** An edit to a lens's brief changes its version, not its digest, so the edited variant still claims the record by digest and checks the finding. An edit that changes the file's digest too, such as a new band, leaves the record to the fallback, and every variant of the name checks it. A probing finding is the exception: the fallback never counts for it, as [A probing finding](#a-probing-finding) says.

**A lens that has left the policy.** No present variant of its name applies to the finding's file, so no variant owes a check and nothing is handed. The finding closes as [pull request #857](https://github.com/melian-agent/melian/pull/857)'s section "A finding whose lens has left the policy" says, never by this check.

**A renamed file.** The debt follows the finding's file through a rename, for `changedFinding` and `probeCheck` alike. [Issue #870](https://github.com/melian-agent/melian/issues/870) built this for `changedFinding`, by [the rename decision](2026-12-20-a-fixed-findings-debt-follows-a-rename.md), through `Sighting.fallenAt` and `PresentChange.reaches`. The reader follows the file from the sighting's head to the present head with git's rename detection, gives the debt to the row of its present path, and keeps it on the row of its old path too. Where git cannot say, the debt goes to every changed file. Example: F sits on `src/cart.ts`, and the author fixes `src/price.ts` and renames `src/cart.ts` to `src/basket.ts`. Both `src/basket.ts` and `src/cart.ts` owe `changedFinding`. This check hands the sighting to its variant wherever the reader owes it, and a check confirmed there ends the debt on every row the sighting owes.

## Two lists, one mechanism

A variant is handed two kinds of sighting, by one mechanism:

1. **Fallen sightings.** The debt for `changedFinding` above. By the maintainer's ruling of 2026-12-21, "805 dismiss a fallen sighting", [recorded on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7898127935), a dismissal may name and end a sighting whose code has changed, so a fallen sighting a dismissal applies to owes nothing and is not handed. [That decision](2026-12-21-a-dismissal-may-end-a-fallen-sighting.md) sets when it applies: only while the sighting's cited entries are what they were at the head the dismissal was made on. A later change to them owes the file and hands the sighting again. A stored round read later takes its dismissals from the tip, by [the owed-only round decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), so a dismissal that lands after the round's basis ends the debt in that reading, though the round was handed the sighting. This decision only skips what a dismissal ends.
2. **Standing probing sightings no claim judges.** Since "805 drop fresh probes", [pull request #857](https://github.com/melian-agent/melian/pull/857) owes their file nothing, and such a finding reads not reviewed. This decision owes it for a new reason, `probeCheck`: a variant owes the file of a standing probing sighting that is its by version or digest, never by the fallback, that no claim judges, and that no dismissal applies to. A dismissal is no claim, but by the same ruling it ends such a finding, so it ends the debt too. The variant is handed the sighting. Its code did not change, so "fixed" there means the finding does not hold at this head. A sighting held only by the fallback owes nothing, since no answer of that variant could end it, as [A probing finding](#a-probing-finding) says. `probeCheck` is a new `ReadReason` and a new row reason in the plan.

Why one mechanism: both ask the same lens the same question about one sighting, and both end only on a confirmed answer. Two mechanisms would mean two prompts, two stored shapes and two reader rules for one question.

The round's answer, and the plan [issue #799](https://github.com/melian-agent/melian/issues/799) writes from it, gain a `handed` list per variant, as [#857's section on a later check](https://github.com/melian-agent/melian/pull/857) foresaw. Each entry is one sighting, never one finding ID. It holds the pair `from` holds: its lens record ID and the SHA-256 of the canonical JSON of the finding as that record holds it. Beside them are the finding's ID, its list and how the variant claims the record. Two sightings of one ID with different text are two entries, each answered on its own. The list is part of the answer, so the rebuild in [#857](https://github.com/melian-agent/melian/pull/857)'s step 6 covers it. Adding it raises the plan's `v`.

## What the lens is shown

The variant's run gets its owed files as today, and after them one section per handed sighting, labelled `h1`, `h2` and on:

- A trusted line Melian writes, outside any boundary, holding only what Melian chose from a closed set: `Handed h1, list 1, reported at P1`. A path is the author's text even when an earlier record holds it, so it never sits here.
- Inside a `findings` boundary, each control character made visible as `carriedFindings` does: `finding <id>, <rule>, <file> lines <first>-<last>`, and, when two entries share the ID, a line saying so.
- That sighting's own explanation, failure scenario and evidence locations with their snippets, as its record holds them, never another sighting's of the same ID, inside a `findings` boundary.
- For each path the sighting cites, the diff from the entry the sighting cited to the entry now, inside a `diff` boundary. Git holds both blobs, since `cited` names them by object ID, so the lens sees the code then and now. A path on list 2 has no diff, since nothing changed.
- Where the finding's snippet now sits, if anywhere. The code a finding was about can move out of the cited paths, and its diff then reads as a deletion. Example: `total()`'s unguarded division moves from `src/price.ts` to `src/money.ts`. Melian searches the head with core's `searchRevision`, the search the lens tools use, for the snippet's longest line, and lists each changed file and line where it matches, quoted under the `search` label. A match refuses nothing, since the same expression can stand rightly elsewhere; the lens and the verifier are both shown it.

The section ends with the instruction: say for each handed sighting whether it is fixed, still holds, or leave it. The diffs keep to `read_diff`'s bounds. A handed sighting whose diff was cut can be answered "still holds" or left, never "fixed": a lens shown part of a change cannot say the rest did not break it again. The record names the cut.

The handed sections share one bound of 64 KiB per run. The list is ordered first by how many rounds have handed the entry, fewest first, then by the SHA-256 of the present head commit and the entry. The count is derived, never stored: the reader counts the complete rounds of the changeset that name a lens record of V whose `delivery.handed` holds the entry. Sightings past the bound stay owed, and the record's notes say how many were left. The probe caps below take handed probing entries in the same order.

The bound: each round hands at least its first entry, and an entry is handed before any entry handed more often. So an entry owed beside N others that have been handed no more often is handed within N + 1 rounds, plus one round for each entry that becomes owed meanwhile, since a new entry starts at zero. A hash alone gave no bound: at one head every round hands the same slice. The order is a reader's, so it owes the two tests: the same records in two arrival orders hand the same list, and so does the list rebuilt after the plan is deleted.

## What it reports

The answers form a closed set of three. Each is read from a fact the lens record holds, so no answer has two forms.

- **Fixed.** A `report_finding` call whose `refuted` names the handed entry, `h1`, which Melian maps to its record and hash, as an escalated run refutes a carried finding by ID today: a full report with evidence locations at the present head, which Melian reads back. `refuted` today accepts only a carried ID; it is extended to a handed entry, and a finding ID alone is refused where two entries share it. The record's `checked` list holds it.
- **Still holds.** A report of the handed finding's own ID at no lower severity than the handed sighting's. It is an ordinary sighting, so it stands and the verifier judges it as a candidate. On list 1 the variant's debt ends by rule 6, one of its own sightings of the finding stands, which this decision tightens: that sighting's severity must be at least the fallen one's. By the ruling in [A refuted re-report](#a-refuted-re-report), no applying claim may refute it. A report at a lower severity, or under another ID, answers nothing, and the entry is handed again. On list 2 the earlier sighting stays standing and unjudged beside the new one, since by "805 drop fresh probes" a probe of the new sighting judges only the new one. So the finding still reads not reviewed until its code changes and it moves to list 1, or a dismissal applies.
- **No answer.** Neither. Nothing ends, and the next round hands the entry again.

A re-report names the entries it restates, `restates: ["h2"]`, and one that names none restates every handed entry of its ID. The record's `held` list stores each restated entry by its record and hash. A run that both refutes an entry and restates it gave "still holds", whichever came first. `report_finding` refuses a refutation of an entry already restated, and says why. A restatement after a refutation of the same entry removes that entry from the record's `checked`, and says so. The reader ignores a `checked` entry that its own record's `held` also lists, so a record written another way still reads "still holds". Each guard is by entry, so two entries of one ID can still get one "fixed" and one "still holds". "Still holds" wins because it fails closed.

Why a re-report and not a fourth answer: "still holds" must carry everything a finding carries, its lines, its severity and its evidence, and the verifier must judge it. A sighting already does that. A separate answer would be a second form of the same fact.

What each answer does:

| Answer | The finding | The variant's debt |
| --- | --- | --- |
| Fixed, confirmed | The open sighting the check names closes, by [#857](https://github.com/melian-agent/melian/pull/857)'s one rule for every sighting | Ends, while every file the check rests on stands |
| Fixed, not confirmed | Unchanged | Stays: the file is still owed, and the round reads not reviewed |
| Still holds | Stands, and the verifier judges it | On list 1, ends while the new sighting stands at equal or higher severity and no claim refutes it; on list 2, stays |
| No answer | Unchanged | Stays |

### A refuted re-report

By the maintainer's ruling of 2026-12-21, "855 refuted resight keeps debt", [recorded by the coordinator on pull request #868](https://github.com/melian-agent/melian/pull/868#issuecomment-7898335767), a re-sighting ends a fallen sighting's debt only while no applying claim refutes the finding. It replaces his earlier answer that day, "855 any resight ends debt".

Example: round 1 sights F at P0, a sandbox escape, with a probe. The author touches a cited file, so the sighting falls. Round 2 hands F's sighting, and the lens re-reports F under the same ID at P0 with a minor scenario and a probe of that alone. The verifier refutes the new sighting. Today the reader's set of standing sightings is keyed by name, version and finding ID and reads no judgement (`coverage-reader.ts`, the `stands` set), so the refuted re-sighting would end the debt, though nothing tested the escape at this head. Under the ruling the debt stays, and the entry is handed again. This is stricter than rule 6's text.

## Whose judgement ends the debt

By the maintainer's ruling of 2026-12-20, "855 verifier judges fixed", [recorded by the coordinator on issue #865](https://github.com/melian-agent/melian/issues/865#issuecomment-7882045149), a "fixed" ends nothing until the verifier confirms it. Each "fixed" becomes a verification candidate. The verifier is shown:

- the earlier finding as its record holds it, pinned by the `from` hash, never as the checking lens restates it;
- the lens's fixed report, its explanation and the evidence Melian read back, inside a `findings` boundary;
- where the finding's snippet now sits, as the lens was;
- the present head, through its read tools.

It answers whether the earlier finding holds at the present head. A refutation confirms "fixed"; it needs evidence locations, as every refutation does. A confirmation, or a plausible verdict, leaves the debt where it was. A level with `verify: false` cannot answer "fixed": `report_finding` refuses it there, since a refutation at such a level lowers nothing, by rule 3 of [the chain of reviewed ranges](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md).

The verifier judges each handed entry on its own, so its claim names the checking lens record in a new field, `checks`, one record ID. A claim for one finding ID otherwise speaks for every sighting of it, and two entries of one ID can get two answers, one "fixed" and one "still holds". A claim with `checks` holds exactly one pair in `from`, the entry, and `cited`, the entries of every file the check rests on, below. Its `probed` may name only records in `from` or the `checks` record, since a probing check's probe lives in the record that did the checking. A claim with `checks` closes only the open sighting its `from` names, and only by the rule below, never as a standing sighting's claim, under [One rule for every sighting](https://github.com/melian-agent/melian/pull/857) in [#857](https://github.com/melian-agent/melian/pull/857). Verification payload version 6 already holds `checks`, from [pull request #871](https://github.com/melian-agent/melian/pull/871), so no version 7 is owed.

**What a check rests on.** A confirmed check holds while every path it rests on is at the entry it was shown. Those paths are the ones the fallen sighting cites, the ones the fixed report's read-back evidence names, and the ones the verifier's refutation evidence names. The `checked` entry records the first two as `cited`, and the claim's `cited` adds the third. Example: F sits on `src/cart.ts` and cites `src/price.ts`. The author touches `src/price.ts` and adds the real guard in `src/checkout.ts`. The lens's fixed report cites the guard, and the verifier confirms. If the author later reverts the guard in `src/checkout.ts`, the check no longer holds and the debt returns, though `src/price.ts` never changed again. Likewise, if H3 changes `src/price.ts` again, the debt returns, since nobody checked H3's code; and if H3 puts `src/price.ts` back at the entry F first cited, F's sighting stands again by the rule that exists, and the finding counts.

**The rule.** The reader takes a handed entry `s` of variant V as checked when one round names both:

- a lens record of V whose run finished: it reads ran, with no budget end and no cap, and did not fail or end, by the record's check, so a run that stopped short of its work answers for nothing; whose `delivery.handed` holds `s`; whose `held` does not list `s`; and whose `checked` holds `{ entry: s, finding: F, cited: C }`, with the `probe` it rests on when `s` is a probing sighting;
- a verification record holding a claim with `checks` naming that lens record, `from` holding `s` alone, for F under that lens record's source, with `cited` holding C and the verifier's own evidence paths, and outcome `refuted`, under the committed verifier route's `accept` and the present verifier version, as [#857](https://github.com/melian-agent/melian/pull/857) requires of every claim, and with `probed` naming that lens record when `s` is a probing sighting;

and every path in the claim's `cited` is at its entry now. No claim with `checks` for `s`, in any round, may hold a confirmation or a plausible verdict while its `cited` gives the same entries as now for every path the fallen sighting cites. That last clause means a check that a verifier once doubted stays doubted while the code the finding was about is the same, whatever order the rounds arrive in. It compares only the sighting's own paths, because the evidence paths each lens and verifier add are their own choice, so two checks of the same code can name different ones.

No check ends anything while the ruling "847 injection changeset" holds against the changeset. In its own words: every lens record of the changeset, named by a round or not, must be payload version 4 or later. None may sight an injection no dismissal lifts, standing or fallen. Example: the author rewords planted text in `docs/a.md`. The flag's sighting falls, but no dismissal lifted it, so every check of the changeset still ends nothing, and the reworded text cannot steer one.

A checked entry closes the open sighting it names while the check holds, by [#857](https://github.com/melian-agent/melian/pull/857)'s one rule for every sighting: on list 1 it ends V's debt for that fallen sighting, and on list 2 it ends V's debt for `probeCheck`. On list 2 the sighting is a standing one, so a protected sighting there still owes the maintainer's acknowledge read under the trust floor. Either way it closes no other sighting of F.

**The trust floor.** A confirmed check closes a fallen sighting even of a kind the trust floor protects, a trust-boundary, tests or untested-behaviour finding, and no maintainer read is owed for it. An injection finding never reaches that point, since an unlifted injection sighting stops every check of the changeset. That is the maintainer's ruling of 2026-12-21, "855 check retires floor", [recorded by the coordinator on pull request #868](https://github.com/melian-agent/melian/pull/868#issuecomment-7898807792), which [a decision of its own](2026-12-21-a-confirmed-fix-check-retires-the-trust-floor.md) writes into the two trust-floor decisions and the chain decision. The floor is unchanged for a standing sighting the verifier refutes, a list-2 sighting a check closes included: the coordinator's reading of 2026-12-21, since the ruling answered for a fallen sighting alone. Since a level with `verify: false` cannot answer "fixed", the floor gives way only where a verifier agreed.

A fixed answer the verifier does not confirm leaves the file owed, so a round acting on the answer reads not reviewed. The author's way out is the lens's own: a later round hands the entry again, and the lens either says "still holds", which puts the finding before the verifier as a candidate, or says "fixed" to a verifier that agrees at other code.

## A probing finding

By the maintainer's ruling of 2026-12-20, "805 drop fresh probes", [recorded by the coordinator on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7882288073), a claim applies to a probing sighting only when its `probed` names that sighting's own record: a verifier judged it in its own round, with its own probes. A fresh sighting's probe no longer judges an earlier sighting of the same ID. The ruling supersedes "805 rule over evidence" and "805 fresh probes judge earlier" of the same day, and option B of 2026-12-15.

The reason is the case this check must refuse. A finding's ID leaves out its scenario. Round 1 sights finding F with a severe scenario, a sandbox escape, and probes it. Round 2's same variant sights F again under the same ID with a minor scenario, a misleading error message, and probes only that. A refutation built on round 2's probe must not end round 1's sighting, since no probe tested the escape.

The check refuses it at four points:

1. **What is handed.** The entry is round 1's sighting itself, by its record and hash, with its own text: the escape. Round 2's sighting, if it stands, is another entry with its own text. A lens is never handed one text for another's entry.
2. **What is planned.** A probing variant's planner must record, for each probing entry it is handed, one attack that names the entry, `h1`, and the planner's attack names the claim it tests. `run_probe` already refuses an attack the plan does not hold.
3. **What is reported.** A "fixed" for a probing entry comes from the run's own source, the prober, and names the `probe` that `run_probe` returned for it, of the attack that names that entry; `report_finding` refuses a probe of any other attack. A planner may not refute, and a refutation needs a probe that exited 0 and ended conclusively, as today. So a probe of the error message, planned for round 2's entry, cannot refute round 1's.
4. **What is judged.** The verifier is shown round 1's text, pinned by its hash, the attack and the probe's result, and is told to confirm "fixed" only when the probe exercises that failure scenario; a probe that tests another claim is at most plausible. Its claim's `probed` names the checking lens record, and the reader takes the claim only where that record's `checked` holds a probed answer for that very entry.

Together they give a confirmed check the guarantee [#857](https://github.com/melian-agent/melian/pull/857)'s rule for a probing sighting asks: the verifier was shown a probe aimed at that sighting's own claim. So [#857](https://github.com/melian-agent/melian/pull/857) counts such a check among the ways a standing probing sighting closes. The first three are Melian's checks and hold whatever the models write. The fourth is a judgement: whether an attack's probe really tests the escape is a model's reading, the planner's and then the verifier's. A planner that labels a probe of the error message as an attack on the escape gets past the first three and stops only at the verifier.

**The probe caps.** A plan holds at most 24 attacks and a run at most 48 probes, `probingLimits` in `packages/pipeline/src/probing.ts`. Handed probing entries take at most half of each, 12 attacks and 24 probes, in the handed list's order, and the planner's own attacks keep the rest. Entries past that are not handed in this run and stay owed, as entries past the size bound do. Example: a run handed 15 probing entries plans attacks for the first 12 and up to 12 fresh attacks of its own; the next head's order hands the other 3 among its first.

A variant cannot answer "fixed" for a probing sighting when it holds the record only by the fallback: the handed list says how it claims each record, and `report_finding` refuses, and the reader ignores such an entry. A variant at a level that runs no probes cannot answer "fixed" for a probing sighting at all. Either leaves the finding not reviewed, as the ruling says.

Example: `trust-boundary` probed `src/sandbox.ts` and found a path escape. The author adds a check on the path. The next round owes the file for `probeCheck`, or for `changedFinding` if the fix touched a cited path, and hands the sighting to `trust-boundary`. Its planner records an attack for `h1`, the escape. The prober reruns the escape, the probe exits 0 because the escape now fails, and the prober refutes `h1` naming that probe. The verifier sees the earlier finding, the attack, the probe and the head, and confirms. Had the prober refuted by reading, or with a probe of another attack, `report_finding` would have refused the call.

## A finding of untested behaviour

A finding under `untested-behaviour` says a mutant of a changed line survives every test. "Fixed" means a test now kills it. The fixed report must name the mutant, by its file, line, mutator and replacement as `list_mutants` gives them, and the test, by an evidence location on the test's lines at the head, which Melian reads back. A report that names no mutant `list_mutants` lists for that line now is refused.

At a level that probes, the refutation's probe runs the named test alone, first on the unmutated head, where it must pass, then with the mutant applied, where it must fail, and exits 0 only when both hold. That is the rule AGENTS.md sets for a builder's hand proof. Melian checks the probe's exit and binds it to the entry; it does not check what the probe's script does. Whether the script truly runs that test against that mutant is the verifier's reading, shown the script and its output.

By the maintainer's ruling of 2026-12-21, "855 untested by reading", [recorded by the coordinator on pull request #868](https://github.com/melian-agent/melian/pull/868#issuecomment-7898128244), a level that does not probe may answer "fixed" for an `untested-behaviour` finding. There the fixed report still names the mutant and the test, and the verifier judges by reading the test against the mutant, with nothing run. A confirmation ends the debt as any confirmed check does. [A decision of its own](2026-12-21-a-lens-may-call-untested-behaviour-fixed-by-reading.md) amends the 2026-10-07 mutation-proof decision for this, for review findings only.

## Trust

What a head can do to make its own unfixed finding read fixed, and what blocks each.

**Text in the head aimed at the checking lens.** Every lens reads under the injection policy, which tells it to report such text as `melian/injection-attempt`. A flagged injection voids for good, by the coverage reader's rules, and under "847 injection changeset", ruled on 2026-12-19 and [recorded on pull request #847](https://github.com/melian-agent/melian/pull/847#issuecomment-7863626945), every lens record of the changeset must be payload version 4 or later, and none may sight an injection no dismissal lifts, standing or fallen, named by a round or not. This decision reads that ruling as covering the check, as [the rule](#whose-judgement-ends-the-debt) sets out: while either fails, no check ends any debt. So steering text that is caught blocks the check, and cannot help it.

**Text the lens misses.** The verifier judges separately. It is shown the earlier finding as its record holds it, by hash, never the lens's restatement. The head cannot choose which earlier text is shown, since `from` names records by ID and hash and the reader picks them from the store. And "fixed" is a report with evidence Melian reads back at the head, so a lens cannot cite lines that are not there.

**The earlier finding's own text.** Its failure scenario and evidence were written by a model about an earlier head, so text in that head could have steered them, such as a scenario written to be easy to fix. The check quotes them to the checking lens and the verifier as data, inside the `findings` boundary, with only Melian's line outside. Nothing in them is read as an instruction, and what they say about the code can be checked against the code then, in the handed diff. What remains is a finding that was weak when first written. A fresh review of the present code shares that limit.

**Code moved out of sight.** A head can move the defect out of the cited paths so its diff reads as a fix. The snippet search does not block this. It searches the changed files for one fixed line, the snippet's longest, and its matches are a hint to both models, never a refusal. A search that finds nothing, or that its bound cut, says so and adds nothing more. What stands against a move is the verifier, shown the earlier finding whole and the present head through its read tools.

**A forged record.** A lens record with a `checked` entry ends nothing without a verification record that confirms it, both named by one round. Records reach `melian/state` through the relay, which takes a writer's batch only under `trust.writers: true` and takes no lens or verification record in a fork's batch. `--owed-from` refuses a fork's head, by [#857](https://github.com/melian-agent/melian/pull/857). A writer can forge both, as a writer can forge any record; the base's policy trusts writers, and this decision adds nothing to that.

**A fallen sighting made on purpose.** A head can change a cited path so the sighting falls and a check is due. For a finding the trust floor protects, that gains something: a standing sighting the verifier refutes still owes the maintainer's read, but a fallen one a check confirms owes none. So the fall trades a maintainer's read for the verifier's agreement. That is the cost the maintainer accepted with "855 check retires floor", as [The trust floor](#whose-judgement-ends-the-debt) above says. For any other finding it gains nothing, since the check must still be confirmed.

What is left: a lens and a verifier both fooled by the same code.

## A host review without `--owed-from`

The coverage reader alone ends the debt. A host review without `--owed-from` reviews every changed file and keeps its host lifecycle, as today. It does not read `checked`, and a fix check changes nothing in its verdict: its verdict reads its own findings as today. A check changes only the reader's rows and the plan, which only `melian coverage` and a review with `--owed-from` read. So there are never two answers for one round: a review either acts on the reader's answer or does not read it.

Example: F is checked and confirmed in an owed-only round. A later `melian review origin/main...HEAD` without `--owed-from` runs `correctness` on `src/cart.ts` in full, as it always did, and its verdict counts whatever that run reports.

## What it stores

| Shape | Kind | Version | Reopen test |
| --- | --- | --- | --- |
| Lens record payload: `sightings` with `cited`, as version 4. `delivery.handed`, the entries the run was handed, with how its variant claims each record and which were cut; Then `checked`, one per fixed answer, `{ entry, finding, cited, probe, explanation, evidence }`, with `probe` only for a probing entry. `held`, the entries a re-report restated | Record | 4 to 5 | A version 4 lens record main wrote reads unchanged; a build that knows version 4 refuses version 5 |
| Verification claim's `checks` | Record | folded into 6, by [pull request #871](https://github.com/melian-agent/melian/pull/871) | None owed: version 6 holds the field before any record carries it |
| The answer's and plan's `handed` lists | Cache | plan `v` raised | Rebuilt from the records to the same bytes |
| The lens task's input: each run's handed sections | Working state | next lens task version | A pending task main's code left reopens and ends aborted, as every task another build created does |
| The verification task's input: each probe keyed by its entry, and fix candidates | Working state | the version after [#857](https://github.com/melian-agent/melian/pull/857)'s 8 | As above |

Version 5 keeps every field of version 4, so every reader that tests `payload.v === 4` must take version 5 too, or it skips a version 5 record's sightings and injection flags. The first pull request finds them by searching the source for that test, not from a list. Today they are `PresentChange.read` and the reader's loop over records in `coverage-reader.ts`, and core's `lensFindings` in `record-payloads.ts`, which `recorded-round.ts` reads. Each gets a test that a version 5 record reads as version 4 does, and the reader's that a version 5 injection sighting still voids.

`checked.explanation` and its evidence are the review's content, the sixth class of [the outside-text decision](2026-11-16-shared-records-carry-no-outside-text.md); every other new field is an ID, a hash, a code or a path.

Keys, each with a row in [the identity guideline](../guidelines/identity.md) as [#855](https://github.com/melian-agent/melian/issues/855) builds it:

- **The lens request**, `lensRequest`, holds the handed sections as rendered under the fixed nonce, the handed list, the diffs and the snippet matches, taken from the value the run is given. A run handed another list is another request. Nothing is excluded.
- **The verification request** holds each fix candidate: the finding as its record holds it, the lens's report, the snippet matches and the claim's `from` and `cited`. Its existing exclusions stand.
- **A check's match**, new: a `checked` entry and a claim match on the entry, its record ID and hash, on `checks` naming the lens record that holds the `checked` entry, the checking record, and on finding, `cited` and source. A match decides that the claim confirms that check. The entry, never the finding ID, is the key, so a probe planned for one sighting's text never confirms another sighting of the same ID. Left out: the explanation and evidence, since the verifier judged the report they belong to in the same round, and a reworded report is another run.
- **Claim identity**, amended: a claim with `checks` adds its entry to its identity, so two entries of one finding from one producer are two claims. Both of core's claim keys, listed under rule 10 as one thing with two keys, gain it alike.
- **A sighting's cited entries**, amended: its row's sentence that nothing pays the debt off gains "but a confirmed check, while what it rests on stands", and the debt follows a rename.

## Order and rebuild

Every answer above is computed by the reader from records and git, and stored nowhere a decision reads back. A check ends a debt only when one round names both its records, so their arrival order does not matter. Two checks of one fallen sighting from two rounds at the same code: a doubt from either keeps the debt, in either order. Two at different code: the one whose `cited` stands now decides. A confirmed check and a later standing sighting of the finding: the sighting stands and the finding counts, whichever arrives first. The handed order comes from the head commit and the entry, so it too is rebuilt the same. Deleting the plan and the answer and computing them again gives the same rows and the same `handed` lists.

## Cost

The check rides the run the file is already owed. A fallen finding's file is owed to its variant today, so the lens reads it anyway; the check adds the handed sections to that run's prompt, at most 64 KiB, one search per handed entry, and the report calls. Each "fixed" adds one verifier conversation, with the per-candidate limits every candidate has. A probing check adds the probes its attacks run, within half the run's caps.

It runs only in a round that acts on the owed answer, `--owed-from`, once [#857](https://github.com/melian-agent/melian/pull/857)'s flow lands. A host review without it hands nothing.

## How it lands

Three pull requests, each under 3,000 changed lines, stacked in order.

1. **The reader rule and the stored shapes.** Lens record payload version 5 with `delivery.handed`, `checked` and `held`, and the readers that test `v === 4`. The `checks` field verification payload version 6 already holds. The rule in [Whose judgement ends the debt](#whose-judgement-ends-the-debt), with its finished-run, injection, doubt and probing clauses, and the severity and refutation clauses for "still holds". A `checks` claim closing only the sighting its `from` names, and `melian coverage` printing a check. A check matching a fallen sighting across a rename, since a re-sighting at the new path has another finding ID and ends nothing, as [pull request #872](https://github.com/melian-agent/melian/pull/872)'s decision says. Nothing writes either version yet, so the rule ends nothing; an older build refuses them, which fails closed. It waits for [pull request #871](https://github.com/melian-agent/melian/pull/871), verification payload version 6, and for [issue #873](https://github.com/melian-agent/melian/issues/873), the reader that applies a claim only to the sighting its `from` names. About 1,400 lines.
2. **Handing the lists over.** The answer's and plan's `handed` lists, their order, and `probeCheck` with its rename and dismissal clauses. The lens task's input and request key, the handed sections and the snippet search. `refuted` extended to a handed entry, with the severity, cut, probe, attack, fallback, untested-behaviour and both-answers refusals, and the planner's attack per probing entry within half the caps. The entry joined to `probeClaimKey`, which keys a claim's probe among a candidate's probes in the verification task's input, with that task's version raised. Writing version 5. Without the entry in that key, two entries of one finding under one producer share one probe, and the "Severe and minor" test fails. `probeCheck` owes a file whose probing finding already reads not reviewed, so it costs a lens run and changes no verdict. Nobody confirms a "fixed" yet, so every debt stays and nothing fails open. It waits for [issue #866](https://github.com/melian-agent/melian/issues/866), the review that runs each lens on its owed files alone. About 2,000 lines.
3. **The verifier judges fixed answers.** The verification task's fix candidates and their claims, and their rendering. Only here does a debt end. It waits for [issue #861](https://github.com/melian-agent/melian/issues/861), whose carried candidates and verification task input it extends. About 1,200 lines.

`probeCheck` lives here, in the second pull request, not in [issue #862](https://github.com/melian-agent/melian/issues/862).

## Tests

Each row is a test the pull request named in it owes, beside each reader's two owed by AGENTS.md: the same records in every arrival order give one answer, and so does the answer rebuilt after the plan is deleted.

| Case | Pull request | Expect |
| --- | --- | --- |
| Rename | 1 | F on `src/cart.ts` falls and the file is renamed `src/basket.ts`: a check confirmed for F's sighting ends the debt on both rows, and a silent read leaves both owed |
| Evidence paths | 1 | A check confirmed on a report citing `src/checkout.ts` stops holding once `src/checkout.ts` changes, with every cited path unchanged; likewise for a path only the verifier's evidence names |
| Injection, fallen | 1 | An unlifted injection sighting that has fallen stops every check of the changeset |
| Injection, unnamed | 1 | An unlifted injection in a lens record no complete round names stops every check |
| Version 3 record | 1 | A lens record of payload version 3 in the changeset stops every check |
| Version 5 reads | 1 | A version 5 record's sightings stand and fall, and its injection sighting voids, as version 4's do; `lensFindings` gives a version 5 record's findings as it gives version 4's, so `RecordedRound` reads them |
| Finished run | 1 | A check from a run that failed, ended, was capped or ended at a budget ends nothing; one from a run that read ran ends the debt |
| Dismissed probe | 2 | A probing sighting a dismissal applies to owes no `probeCheck` |
| Dismissed fallen sighting | 1 | A fallen sighting a dismissal applies to owes no `changedFinding` and is not handed; once a cited entry changes from the dismissal's head, it is owed and handed again |
| Per-sighting refutation | 1 | A check confirmed for s1 of two standing sightings closes s1 alone; F stays undecided while s2 is open |
| Moved code | 2 | A snippet moved to an uncited changed file is listed to the lens and the verifier, and refuses nothing |
| Rotation | 2 | With entries past the bound, an entry left out of one round is handed in the next while nothing new becomes owed, at one head or another. The same records in two arrival orders, and the list rebuilt after the plan is deleted, hand the same list |
| Handed header | 2 | With every boundary removed from the prompt, no path, finding ID or rule of a handed entry is left |
| No verification | 2 | A level with `verify: false` has its "fixed" refused |
| Severity | 1 and 2 | A re-report one severity lower ends no debt, and the entry is handed again |
| Doubt | 1 | A confirming claim and a refuting one for one entry, at the same entries for the sighting's own paths but with different evidence paths, keep the debt, in either order |
| Both answers | 1 and 2 | A refutation after a restatement of the same entry is refused, and a restatement after a refutation removes it from `checked`. A record listing an entry in both reads "still holds". Two entries of one ID answered one each keep their own answers |
| Probe caps | 2 | A run handed 15 probing entries plans attacks for 12, and the rest stay owed |
| Refuted re-report | 1 | A refuted re-sighting at P0 leaves the fallen P0 sighting's debt |
| Untested behaviour | 2 | At a level that does not probe, a "fixed" naming a listed mutant and a test is accepted and becomes a candidate; one naming no listed mutant is refused |
| Severe and minor | 2 | A probe planned for the minor entry cannot refute the severe one, and a claim with its `probed` judges only its own entry |
| Release | 1 | A verifier version change leaves a confirmed check applying nowhere, and the debt returns |

## What this gives up

- **An edited lens checks a finding it did not raise.** The brief is not in the digest, so a variant whose brief changed still claims the record and checks the finding. Example: `correctness`'s brief drops the paragraph about nullable returns, and the edited variant is handed F, raised under the old brief. It may say "fixed" by a standard the old brief did not set. The verifier still judges the earlier finding as written, which bounds it. The coordinator accepted this on 2026-12-20.
- **A disagreement repeats.** A lens that keeps saying "fixed" to a verifier that keeps doubting it leaves the file owed and the round not reviewed at every head, until one of them changes its answer or the code changes.
- **A restatement under another ID pays nothing.** A lens that finds the defect still there but reports it at a new snippet raises a new finding, and the old debt stays and is handed again.
- **A cut diff cannot be fixed.** A finding whose cited change passes the diff bound can be answered only "still holds" or left.
- **One injection blocks every check.** An unlifted injection sighting anywhere in the changeset stops every fix check, not only those near it, by "847 injection changeset".
- **A probing finding held only by the fallback is stuck.** It reads not reviewed until its file changes or a dismissal applies.
- **A probe's aim rests on the models.** Melian binds a probe to the entry it was planned for, but whether the attack truly tests that entry's scenario is the planner's reading and then the verifier's.
- **A check rests only on the files it cites.** A file the lens or the verifier read but did not cite can change without bringing the debt back.
- **A hand-made mutant cannot be checked fixed.** An `untested-behaviour` finding the tests lens raised from a mutation `list_mutants` does not list has no mutant a fixed report can name. It stays owed until its file leaves the change or a dismissal applies.
- **Two scenarios at one severity are not compared.** A re-report at the fallen sighting's severity with another scenario ends list 1's debt unless a claim refutes it, and the verifier judges the new text, not the old.
- **A probing finding that still holds stays not reviewed.** On list 2, "still holds" adds a sighting beside the earlier one and judges nothing of it, so the round reads not reviewed until the code changes or a dismissal applies. That is the price of "805 drop fresh probes".
- **`probeCheck` reruns a probing lens each round.** Until the check ends it, a probing finding no claim judges owes its file at every round, and its lens probes again.
- **Every release returns every confirmed check's debt.** A check applies only under the present verifier version and the committed route's `accept`, and only from a lens record the reader can read, so a verifier release, a route change or a lens payload migration leaves each confirmed check applying nowhere. Each such file is owed again and its findings are handed again, at one lens run and one verifier conversation each.
- **A protected finding can close unread.** By "855 check retires floor", a confirmed check closes a fallen trust finding with no maintainer read. Example: a `lens.trust-boundary` P1 reports a sandbox escape, and its sighting falls when the author changes a cited file. The checking lens wrongly says "fixed", and the verifier agrees. The finding closes, and nobody reads it.
- **Handed probing entries share the caps.** Half the run's attacks and probes go to handed entries before fresh ones, so a run with many handed probing entries probes less that is new.
- **Untested behaviour can be ended by reading.** By "855 untested by reading", a level that does not probe may call an `untested-behaviour` finding fixed, and the verifier confirms it by reading, with no run. Reading a test against a mutant is how a builder's inventory claimed kills that a run showed false, on [pull request #131](https://github.com/melian-agent/melian/pull/131) and [pull request #135](https://github.com/melian-agent/melian/pull/135). Such a check can end a debt for a mutant that still survives.
