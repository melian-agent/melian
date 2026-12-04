# A lens whose lowest severity is P0 keeps its scale

[Issue #655](https://github.com/melian-agent/melian/issues/655), [pull request #659](https://github.com/melian-agent/melian/pull/659). The round on `61848c503` found that a lens whose lowest severity is P0 was told to report a lower defect at P0 for the verifier to lower, though the verifier never lowers a P0 and lowers only one step. The coordinator asked for the least fix on 2026-12-04.

- `0dc2e3ae8`: `#scale` in `packages/core/src/lens.ts` shows the levels below a lens's lowest severity only when that is P1 or P2, and says the verifier may lower one step. A P0-only lens reads its own levels, as before. The scale test in `packages/core/test/lens.test.ts` failed at line 1847 before the fix, finding `P1: ` in the P0 lens's scale, and passed after it, 165 of 165. The decision, `docs/guidelines/core.md`, `docs/design.md` and the probing-turns golden take the new wording.

[The inventory](2026-12-04-issue-655-p0-scale-mutants.json) lists the mutants of `61848c503...0dc2e3ae8`, with claims for `packages/core/src/lens.ts`. A scratch runner applied each of the 11 generated mutants at `0dc2e3ae8`, checked the replaced text against the mutator, and ran the scale test alone, which collected exactly one test and passed unmutated first. All 11 were killed. The four string-literal mutants are ignored by configuration.
