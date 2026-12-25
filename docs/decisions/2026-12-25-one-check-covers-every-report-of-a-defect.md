# One check covers every report of a merged defect

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), which reports of a merged defect a judgement closes

Status: the maintainer ruled on 2026-12-24, in the coordinator's session: "792 one check covers both". [The coordinator recorded it](https://github.com/melian-agent/melian/issues/792#issuecomment-8051067525) on [issue #792](https://github.com/melian-agent/melian/issues/792).

## Problem

Two lenses can report one defect under different rules, so with different finding IDs. Melian merges the reports and the verifier judges the defect once. The verification record holds a claim for each report, and each claim lists every file the merged defect cites.

Example: the correctness lens reports a changed return value, citing `src/a.ts` and its caller. The contracts lens reports the same change, citing `src/a.ts` alone. The reader used to compare each claim's files with that one report's files. The narrower report cites fewer, so the reader listed it for the verifier again, though the verifier had judged it.

## Decision

When two lenses report one defect and the verifier judges them together, that one judgement applies to each report. A claim closes the report it names, though the claim rests on more files than that report cites.

The judgement holds for as long as every file it rests on is unchanged. When one of them changes, it applies to none of the reports, the one that never cited that file included.

[Pull request #892](https://github.com/melian-agent/melian/pull/892) already closes each report by the text its claim names, so this decision adds tests and no code.

## What this gives up

A change to a file only one report cites sends the other report back to the verifier.
