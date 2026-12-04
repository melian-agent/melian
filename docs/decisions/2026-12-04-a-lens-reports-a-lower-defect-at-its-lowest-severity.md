# A lens reports a defect below its severities at its lowest severity

Amends: [Lenses report every real defect they meet](2026-11-28-lenses-report-every-real-defect.md), the severity scale a lens reads, for a lens whose severities stop above P3

Status: ruled by the maintainer on 2026-12-04, in the coordinator's session, [recorded on pull request #659](https://github.com/melian-agent/melian/pull/659#issuecomment-7400834963), as option A.

## Problem

[The decision that lenses report every real defect](2026-11-28-lenses-report-every-real-defect.md) asks every lens to report every real defect it meets, and rates each on one scale. A lens read only the levels of that scale it may report, so a lens whose severities stop above P3 never learned what to do with a P3 defect.

Example: `correctness` may report P0, P1 and P2. It meets a wrong error message, which the scale rates P3. Its instructions show no P3, so it either drops the defect or rates it P2 without saying why.

## Choice

A lens whose lowest severity is P1 or P2, and that may not report `nit`, reads the scale from its highest severity down to P3. It is told that a defect rated below its lowest severity is still a finding: it reports it at its lowest, and the verifier may lower it one step. A lens whose lowest severity is P0 reads only its own levels, as before, since the verifier never lowers a P0: a P3 defect reported at P0 would stay at P0 and block. The severities it may report do not widen, so `report_finding` still refuses P3 from `correctness`. A lens that may report P3 or `nit` reads the scale as before.

## Why

The verifier already lowers by one step a finding whose own scenario does not meet its level. Reporting at the lowest severity keeps the defect and leaves the rating to the verifier, without letting a lens file under a severity its policy never allowed.

## What it costs

A lower defect arrives high, and costs a verifier's read before it settles. The verifier lowers one step, so a P3 defect a P1 lens reports settles at P2, and where the verifier does not run it stays at the lens's lowest.
