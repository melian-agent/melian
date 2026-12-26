# Melian decision log

One file per decision that shaped Melian: what was chosen and why. [design.md](../design.md) explains each decision in full.

A new decision is a new file, so two pull requests that each record one never touch the same lines and never conflict. Never edit another decision's file. To reverse or change a decision, add a file that names the one it replaces in a `Supersedes:` line. One exception, by the maintainer's ruling of 2026-11-14: a maintainer may compact the log in a pull request of its own that does nothing else, as [the long-index decision](2026-12-26-a-long-decision-index-warns-the-maintainer-may-compact-the-log.md) records and [the decisions guideline](../guidelines/decisions.md#compacting-the-decision-log) describes.

The log was compacted on 2026-12-26. The 181 files that carry that date and a number, such as TRUST-1, restate every decision then in force. [Melian's principles](2026-12-26-melians-principles.md) holds the rules that many of them share. The 484 files they replace are in [the archive](../decisions-archive/README.md), as history. Nothing there is in force.

Name a file `YYYY-MM-DD-<slug>.md`, dated the day the decision was made, with the slug taken from its title. The compacted files carry the date of the compaction, since most of them join decisions of several dates; each gives those dates in its text. A new decision needs no number: the numbers only let the compacted files name each other. A gap in the numbers is an entry that was merged into another before the log was compacted. Each file follows this template:

```markdown
# <Decision>

<what holds now>

Why: <the reason>

Decided: <who decided, when and where>

State: <what is not built yet, when something is not>

Serves: <the promises it helps keep, by number>

Supersedes: <file name of the decision this replaces, when there is one>
```

## How to read a decision

- **Decided** says who. "Maintainer" means he ruled on that date, or, for 2026-12-26, that he answered in the coordinator's session. "(cs)" means the ruling was given in that session. "Not recorded" means the older files name no one. A decision with no such line has no decider on record, or only step 26's audit restored it.
- **(ratified)** follows a choice the coordinator or a builder made. The coordinator ratified it as standing on 2026-12-26. It is still not a ruling.
- **(decided, not built, issue #N)** marks what has been ruled and does not run yet. The text beside it says what happens today.
- **State** is given only where the rule is not simply built.
- **Serves** gives the promises in [What Melian promises](../promises.md) that the decision helps keep. "Serves: none" marks one that no promise needs.
- The decisions numbered PROCESS say how the team builds Melian. Most serve no promise on the page.

## Words used here

**The change**
- **Base and head.** The base is the commit a change merges into. The head is the commit under review.
- **Changeset, revision.** A changeset is one change over its life, such as a pull request. A revision is one base and head of it.
- **Hunk.** One block of changed lines in a diff.
- **Tree entry.** Git's mode and content hash for a file at a commit.
- **Policy.** The repository's `melian.yaml` files, which say how Melian judges. A nested one sits in a folder below the root.
- **Writer.** A login with write, maintain or admin permission on the repository.

**The review**
- **Round.** One run of the review. A **full round** reviews the whole change. An **owed-only round** reviews what earlier rounds left. A **host round** runs on a person's machine. An **Actions round** runs on GitHub.
- **Check.** Anything that must report before a verdict: a static check (Biome, tsc, Enola, mutation), a guardrail, a lens or the verifier. A **guardrail** is a rule Melian runs itself.
- **Lens.** A model reviewer with one job. Its **level** (`quick`, `careful`, `deep`) says how hard it looks. Its **band** is the range of levels policy allows.
- **Tier.** Either a list of checks (`fast`, `standard`, `full`) or a class of model (`light`, `medium`, `heavy`).
- **Triage.** A cheap model that picks each lens's level.
- **Planner, prober, probe.** A planner plans attacks on the change. A prober runs a small script, a probe, to test each.
- **Verifier.** A model that judges what the lenses reported. Its judgement is a **claim** about a report.
- **Adjudication.** The step where Melian's own code turns findings into a verdict.
- **Not reviewed.** The verdict when something that had to run did not.

**Findings**
- **Finding, sighting.** A finding is one defect. A sighting, or report, is one lens's or check's account of it in one round. A sighting **stands** while the code it cites is unchanged, and **falls** when that changes.
- **Resolution.** What a finding asks for: `silent`, `advisory`, `acknowledge` (a person must read it) or `block`.
- **Cause.** `introduced` by the change, `affected` by it, or `pre-existing`.
- **Catch-all.** The rule a lens uses for a defect none of its own rules fits.
- **Policy notice.** A finding that asks a person to read a change to the rules.
- **Trigger, proof.** The changed code a dismissal answered. If it changes, the dismissal reopens.
- **Owed, debt.** A file a lens must still read, or a fixed finding nobody has confirmed.

**Records**
- **Host.** A machine that runs Melian.
- **Key.** A hash that decides whether two results are the same work.
- **Record, store, tip.** A record is one fact, never changed once written. The shared store holds records for every host. The tip is its newest state.
- **Account.** The record that says what a round counted. Its **basis** names the policy and store commits an owed-only round worked from.
- **Fails closed.** When unsure, reads as not reviewed or not trusted.
- **Golden.** A stored example change with the findings a reviewer should make.
- **Review of record.** The Claude review each of Melian's own pull requests gets, which Melian is measured against.
