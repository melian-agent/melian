# Issue #636: merging main after pull request #536

[Pull request #648](https://github.com/melian-agent/melian/pull/648) merged `main` at `d069e185e`, after [pull request #536](https://github.com/melian-agent/melian/pull/536) took the verdict document to version 16. This branch's verdict document is version 17 and the findings document stays at 12.

Main had also given each light fallback its own thinking level. On main the walkthrough and triage ask one model, so they took only the first credentialed model's level. Here both fail over along the whole route, so each fallback now runs at its own level, or else at the route's, as a lens's route does:

- The walkthrough's request key holds each fallback's level, a failover configures the next model at that level, and the stored walkthrough's `by` names the level the answering model ran at.
- `RouteTextModel`, which asks triage's route, asks and names each model at its level. Main's `route-shapes.test.ts` expected triage to name only the first model a failover asks; it now expects every model, each at its level.

Tests: "asks a fallback at its own level" and "at the route's level when it names none" in `summarize.test.ts`, "asks and names each model at its own level, or else at the route's" in `models.test.ts`, and "keys each fallback's own level" in `walkthrough-request.test.ts`.

These lines guard what a key matches and what a stored walkthrough records, so each mutant ran by hand against its named test alone, which collected one test and passed unmutated:

| File | Mutant | Test | Result |
| --- | --- | --- | --- |
| `summarize.ts` | failover drops `thinkingLevel` | asks a fallback at its own level | killed |
| `summarize.ts` | `next.thinking ?? task.input.thinking ?? null` to `next.thinking ?? null` | asks a fallback at the route's level when it names none | killed |
| `summarize.ts` | `by` at `task.input.thinking` alone | asks a fallback at its own level | killed |
| `models.ts` | `entry.thinking ?? ordered.thinking` to `ordered.thinking` | asks and names each model at its own level | killed |
| `models.ts` | `entry.thinking ?? ordered.thinking` to `entry.thinking` | asks and names each model at its own level | killed |

Fixtures: main's `verdicts-v15-main`, recorded at `2304de2a`, keeps its name. This branch's version-15 fixture with a walkthrough moves to `verdicts-v15-walkthrough-main`. `verdicts-v16-main`, recorded from `d069e185` with the same recording test, replaces `verdicts-v16-pr-536`.
