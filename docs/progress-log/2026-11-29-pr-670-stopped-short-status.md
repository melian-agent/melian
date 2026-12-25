# Pull request #670: the status says a lens stopped short, and names the attacks it left

[Pull request #670](https://github.com/melian-agent/melian/pull/670) counts a lens a budget stopped, with a note. A passing `melian/review` status could then hide that note. By the maintainer's ruling of 2026-11-29, recorded on [the pull request](https://github.com/melian-agent/melian/pull/670#issuecomment-7253814407), the status description now ends "; 1 lens stopped short" or "; N lenses stopped short", on success and failure alike, from `verdict.reviewStatus` in core and from `scripts/round.mjs`. It decides nothing.

The review of record's finding R1 said the stopped-short line hid the attacks a prober never reached. The coordinator's answer, not a ruling: name them in that line from core's `describeStoppedShort`, so the terminal, the published body and the round comment show the same words. A `ran` lens record now carries `unreached`, the attacks' numbers. The fingerprint leaves it out, since the reason says the same, and the identity guideline's `Verdict.fingerprint` row says so.

No stored version changes. `unreached` is optional: a record without it, as every older build wrote, reads and renders as before, and the golden verdict an older Melian wrote still hashes to `9bd5cfd9b352dee8` in `packages/core/test/render.test.ts`. A record with it, read by an older build, keeps the field and renders the reason it already carried.

## Tests first

Ten tests failed first at commit `cc0349c69` for the reason reported: the status descriptions in core and in the round workflow lacked the suffix, and the stopped-short line in core's renderer, the review body and the round comment lacked the attacks. After the fix, the eight affected files passed, 463 tests.

## Mutants

`melian mutants list` over the fix commit, `cc5d1f912`, with `--claims-in` for `packages/core/src/adjudication.ts`, `packages/core/src/render.ts`, `packages/pipeline/src/review.ts` and `scripts/round.mjs`, listed 100 mutants that owe claims. The inventory is [2026-11-29-pr-670-stopped-short-status-mutants.json](2026-11-29-pr-670-stopped-short-status-mutants.json). A scratch runner applied each one and ran its named test alone, which passed on the unmutated head first: 96 are killed, 90 by existing tests and 6 by tests this pass added, and 4 are equivalent with a reason each. The commit that added those tests, `7ed5cac83`, says "90 of the fix's 100 mutants are killed, 6 by these tests"; the 6 come on top of the 90. The fingerprint's exclusion of `unreached` is a destructuring the enumerator does not mutate; removing it by hand fails `hashes a verdict alike with or without unreached attacks, which the reason restates`, and restoring it passes.
