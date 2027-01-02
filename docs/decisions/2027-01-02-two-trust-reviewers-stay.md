# Melian keeps two trust reviewers on its own changes

Amends: [Probing is on for Melian's own rounds, in a lens of its own](2026-11-16-probing-on-for-melians-own-rounds.md), "the second lens goes"
Amends: [The trust floor covers Melian's probing lens](2026-11-16-trust-floor-covers-the-probing-lens.md), its "Retirement"
Amends: [A probing planner reports what it reads](2026-12-04-a-probing-planner-reports-what-it-reads.md), "The first of three pull requests that end with one trust lens"

Status: ruled by the maintainer on 2027-01-02, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/497#issuecomment-8299945840): "All as recommended", to a list that held "Keep both trust reviewers". It takes the place of his ruling of 2026-12-04 that the two become one.

It changes how Melian reviews its own repository, and nothing it does for another.

## Problem

Two trust reviewers read each of Melian's own changes. `trust-boundary` reads. `trust-boundary-probes` holds the same instructions, and also runs small scripts. The second began as a stopgap, because a level that probes could not report what it read. Since [pull request #700](https://github.com/melian-agent/melian/pull/700) it can, so one could do both jobs.

Example of what the first still adds: `melian publish` checked for waiting planted text once, before it posted, and never again. A report that came in between was missed, and the green status went up over it. The reading reviewer said so. The other trust reviewer read that file six times and did not, and nor did anyone else.

## What was measured

The shared records hold 273 rounds, on 88 pull requests, in which both finished and the second ran its scripts. In many of them the two were shown different files, so findings were compared only on a file both were shown. Two findings count as one place when they share an ID, or sit within 12 lines of each other in one file.

| | Reads | Reads and runs scripts |
| --- | --- | --- |
| Distinct findings | 230 | 353 |
| Places the other named in no round of that pull request | 78 | 140 |
| Mean cost of a run | $0.76 | $1.72 |

A fresh reviewer judged the 78 against the code they were about. Another reviewer had named the same defect in 51. Of the other 27, 18 were real, seven were minor and two were wrong. The 18 are nine P2 and nine P3, on 12 pull requests.

## Choice

Keep both, as they are. No setting changes, and the trust floor keeps both names.

That is about one real defect in every five pull requests that nobody else names, at about $12 each.

## Why two that are so alike

The reading reviewer is not the better one: the other names more. Nor does it know something the other does not. It named each of the 18 in only one of its own runs, even where it read the file 17 times.

So the gain is a second look at code where a miss costs most. Reviewers sample what they read, as [the convergence rules](2026-10-15-review-loop-convergence-rules.md) say, and two looks sample more than one.

## What was not chosen

- **One reviewer that reads and probes.** It is simpler, and leaves one reviewer fewer to answer. It was built on a branch that was not merged. The tests it touched passed, and it had no review and no live run. It loses the defects above, less whatever chance gives back.
- **Reviewing old pull requests again with one reviewer.** Ten runs would cost about $25, and say less than the 273 rounds do.

## Limits

- **One judge, one pass.** The builder checked four of the 18 in the code, and they held. The 51 were matched on the text of the findings, some of it cut short.
- **Chance is not separated.** Two runs of one reviewer also differ. Nothing here says that two different reviewers beat one that runs twice.
- **Melian's own code only.** Another repository runs `trust-boundary` alone by default, and this says nothing of what it would gain from two.
- **The rest of the 140 were not judged**, so this does not say how much more the other reviewer is worth.

## When to look again

Once [the reviewer with a shell](https://github.com/melian-agent/melian/issues/781) has been measured, as the coordinator recorded with the ruling. Two runs of one reviewer, compared with one run of each of these two, would also settle what chance gives.
