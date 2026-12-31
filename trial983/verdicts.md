# Verdicts on 67 of the 87 findings, for issue 983

Not for `main`. `verdicts.json` holds one verdict for each finding, by its number in [the list](https://github.com/melian-agent/melian/blob/ce4060a9dd49da4e43da22342dc1ec1a540900c2/trial983/list.md). I judged them on 31 December 2026.

**I did not judge numbers 51 to 70.** They are on a commit of my own, on pull request #968, whose old review I had read and answered. builders-1 judges those.

| Fix | Findings | Real | Distinct real problems | At P2 | New with the fix |
| --- | --- | --- | --- | --- | --- |
| `f5297f098...2ccd3e626` | 29 | 25 | 12 | 5 | 3 |
| `60719e0a3...1f9284a41` | 21 | 21 | 6 | 2 | 2 |
| `88d1ede5f...d939ab5d1` | 4 | 4 | 4 | 2 | 1 |
| `8e95fb4a5...846ef62d3` | 13 | 11 | 4 | 0 | 1 |
| **All** | 67 | 61 | 26 | 9 | 7 |

None is P0 or P1.

## How I judged

- **I read the code at each fix's second commit,** and the first where it mattered. I ran code for one group only, numbers 47 and 50. The rest I settled by reading.
- **A finding is real when the problem is there,** even where the finding overstates it. Numbers 30 and 45 do.
- **`lines`** is `changed` for a problem on a line the fix changed, `caused` for one it caused elsewhere, and `before` for one that was there already. A problem in a line the fix edited, in words it left alone, is `before`.

## Not wholly blind

- **On `88d1ede5f...d939ab5d1`,** I had seen the headline of one finding of the old review that day: that publishing in a repository that shares its reviews no longer sets the status this machine's own review gives. It was on `packages/cli/src/commands.ts`, lines 711 to 726. It touches numbers 71 and 72, marked `headlineSeen`.
- **On `f5297f098...2ccd3e626`,** I later built from that decision, so I know it well. I do not remember reading its old review.
- I opened none of the reviews, the shared records or issue 983 for this.

## The ones I was unsure of

They have `unsure` set, and each reason says which way it could go.

- **5, 24, 29** (real, P2): The line says such a finding is never a candidate, and that a rerun ends the wait. Lines 102 and 113 say otherwise on both. It was wrong before this fix, which mended the same words at line 171 and missed this copy. It could be P3, since the rule itself is stated right twice.
- **18** (noise): A job that would forge the basis could as well forge what each record says it was shown, so the check proposed adds little. It would catch a bug, so someone could call it real at P3.
- **19** (real, P3): A stored round's reading moves when the verifier's text does, with no record changed. Line 259 accepts that for a new round, and says nothing of a stored one. It could be meant.
- **22** (noise): Each of the four is linked elsewhere in the file. A strict reader of 'link every one you mention' would call it real at P3.
- **27** (noise): The entry says whose word it was and that the ruling named the same lens, and line 253 states the cost. It is true that no link leads to that relay, so someone could ask for one.
- **30, 45** (real, P3): The rule that a migration branches on fromVersion is in no file the conventions lens is given. Both findings overstate: three of the rules they name, on GIT_CONFIG_COUNT, matchesGlobs and worktreeCommand, are in the guidelines. The decision accepts the loss in one sentence, so someone could call it noise.
- **31, 32, 33, 39** (real, P2): The notice now shows a changed hash, and nothing says which text to read. It could be P3, since the line does say what a new hash means.
- **71** (real, P3): It still says an unresolved acknowledgement maps to failure, with no exception. Earlier commits of the branch changed the behaviour; this fix records the change in the decisions and leaves this page. It could be called caused by the fix.
- **72** (real, P2): A pull request moved to another base takes this machine's review alone, and the status it sets stays on the commit when the pull request moves back. The decision names a red one that moves, and not a green one.
- **74** (real, P2): The task reads the round again and compares its ID alone. RoundWriter.record writes a new verdict under the same ID. The fix narrows the gap and does not close it. I did not show that a dismissal can finish inside it.
- **75, 78, 79, 80, 83, 84, 85, 87** (real, P3): A failed probing run keeps its planner's model only where a content filter refused one before it. After a usage limit the finder is taken to be the route's first model, so the planner can judge its own claim first. It could be P2 as a rule about who judges whom. The review reads not reviewed anyway.
- **76** (noise): The sentence is long and holds three thoughts, but its meaning is plain and the rule gives 25 words as a guide.
- **82** (real, P3): A run that did not finish gives no model for its prober, so the route's first is taken for the finder. It is the first problem's twin for the other role, and one fix might answer both.
