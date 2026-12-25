# Issue 489: take lens record payload version 3 after pull request #670

Builder agent: [pull request #670](https://github.com/melian-agent/melian/pull/670) landed first and took lens payload version 2 for the check's unreached attacks. This branch had taken version 2 for the lineage's `answeredAt`. The coordinator directed the fix on 2026-11-30: merge main and take version 3.

- `1b63ea0d7` merges main. A lens record is now version 3, whose check holds both `unreached` and the lineage's `answeredAt`. The reader takes version 2 under a schema of its own, whose lineage names no `answeredAt`, and version 1 as before. Verification records stay at version 2, which #670 did not touch. The merge drops main's version-1 lens sample, whose default lineage now names `answeredAt`, in favour of this branch's sample with the version-1 lineage, and adds a version-2 sample.
- `3f959055d` adds `packages/pipeline/test/fixtures/lens-payload-v2-main/`, recorded by main at `7b70a1dd7` with the lineage fixture's own capture script, and a test that today's reader reopens its version-2 lens records and stands their round.

Mutants: the Stryker instrumenter listed 10 on the lines the merge wrote in `record-payloads.ts`, and 2 more were made by hand. A scratch runner applied each one and ran its named test alone, which passed unmutated and failed mutated, so 12 of 12 were killed at `3f959055d`:

- line 230, the unreached bound `{ minimum: 1 }` emptied: "refuses a lens payload whose check/unreached/0 is 0";
- line 231, the version-3 check's fields emptied: "accepts a whole lens payload, sample 4";
- lines 233 and 295, the version-2 check's and payload's fields emptied: "accepts a whole lens payload, sample 8";
- line 572, the version-1 test forced true, or `!==`: sample 4; forced false: sample 6, the version-1 record;
- line 572, the version-2 test forced true, or `!==`: sample 4; forced false: sample 8, and by hand the reopen test of the `7b70a1dd7` fixture;
- `review-records.ts` line 176, the writer's version set back to 2, by hand: "writes a lens run's record that its kind's check accepts, with its findings in ID order".
