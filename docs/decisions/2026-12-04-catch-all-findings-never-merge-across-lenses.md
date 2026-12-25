# Two lenses' catch-all findings never merge into one defect

Amends: [Lenses report every real defect they meet](2026-11-28-lenses-report-every-real-defect.md), the promise that two lenses' catch-all findings on one line are two findings, which now holds for defects too

Status: ruled by the maintainer on 2026-12-04, in the coordinator's session, [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659#issuecomment-7400834963), as option A.

## Problem

[The decision that lenses report every real defect](2026-11-28-lenses-report-every-real-defect.md) stores a catch-all finding as `melian/other-defect:<lens>`, so two lenses' catch-all findings on one line get two IDs and two dismissals. Adjudication then merged them again. `Adjudication.defects()` treats two findings from different checks as one defect when they share a snippet, or are both introduced through one hunk, whatever their rules.

Example: `correctness` reports a wrong error message and `contracts` a broken caller, both under the catch-all, on one line. They merge into one defect, one finding speaks for both, and the other's scenario is lost from the verdict.

## Choice

Adjudication never merges two findings that are both under a catch-all rule. Two lenses' catch-all findings stay two defects, by the snippet and by the hunk. A catch-all finding still merges with another lens's declared rule, as any two rules do, unless `ruleAliases` says otherwise.

## Why

A catch-all names no kind of defect. Two lenses' catch-all findings on one line agree only that something is wrong there, so a merge would join different defects far more often than the rule-blind merge does for declared rules.

## What it costs

The same defect reported by two lenses under their catch-alls shows twice and takes two dismissals.
