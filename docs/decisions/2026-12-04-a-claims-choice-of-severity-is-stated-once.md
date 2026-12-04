# A claim's choice of severity is stated once

Status: ruled by the maintainer on 2026-12-04, in the coordinator's session, for [issue #688](https://github.com/melian-agent/melian/issues/688): a builder implements design B, as [the issue's comment](https://github.com/melian-agent/melian/issues/688#issuecomment-7401590582) sets out. The stored field and its version bump are the builder's choice, which the coordinator accepted on 2026-12-04.

Amends: [2026-11-28-a-claims-first-report-stands.md](2026-11-28-a-claims-first-report-stands.md), its rule 1 and "What this gives up", for a report that states a choice of severity after one that stated none

Choice:

1. `report_verdict`'s `lower` is `{ severity, reason }`, the string `"none"`, or absent. The instructions, the schema and its error, and the tool's description tell the verifier to state one on every confirmed or plausible report. The schema refuses any other value, such as `"None"`, `null` or `{}`, and its error names `"none"`.
2. A confirmed or plausible report with no `lower` is recorded, and the lens's severity stands. The tool says no choice of severity was stated, and that one later report at this verdict may state it. Nothing is refused for a missing `lower`, and a refuted report needs no choice.
3. A later report at the same verdict that states a choice is taken when no earlier report of the claim stated one. `Lowering.refusal()` judges its lowering as before. The stored report keeps its verdict, reason, answers and evidence; it takes only the choice, and with a lowering, the lowering and the evidence it rests on. The tool answers `recorded the choice of severity for c1`.
4. Once a report has stated a choice, `"none"`, a lowering, or a lowering the fence refused, no later report at the same verdict changes it, as the first-report decision says. A stronger verdict still replaces the record whole.
5. The stored verification records the stated choice as `choice`: `none`, `lowered` or `refused`. The findings document goes to version 13. A version 12 record has no `choice` and counts as one that stated no choice.

## Problem

The verifier may lower a claim one step by passing `lower`. When it left `lower` out, the tool answered only `recorded verdict for c1`, and under the first-report decision a later report at the same verdict could not add one.

Example: on two of ten holdout reviews on 2026-12-04, at [pull request #659](https://github.com/melian-agent/melian/pull/659)'s build at `9333b5847`, the verifier's notes said a P1 was too high. Its report carried no `lower`. It then sent a second report with one, which the tool refused, and the P1 blocked the merge.

## Why this design

- The verifier forgot the field; it did not decide against lowering. So a report with no choice leaves one later chance, and a stated choice, `"none"` included, closes it, as the first-report decision's rule did for every report.
- Refusing a report with no `lower` was the first design. The attacking review showed it lets a refuted report of the same claim stand alone: the confirmed report is refused, and the confirmed finding drops out. Recording the report and taking the choice later keeps confirmed winning.
- Whether a choice was stated cannot be read from the old record: a record with no `lowered` came from no `lower`, from a kept severity, or from a refused lowering alike. So the record says so in a field of its own.
- A version 12 record never meets a new report as its stored one. Verifications are kept per verifier version, and this change moves the version hash, so stored rounds are verified once again.

## What this gives up

A verifier that states `"none"` and then reads further cannot lower the claim at the same verdict. A stronger verdict replacing a `"none"`, and the verdict JSON showing a lowering on a merged finding that still blocks, predate this and stay as they are.
