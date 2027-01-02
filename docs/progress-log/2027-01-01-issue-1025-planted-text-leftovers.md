# Five points left by the wait for planted text

Date: 2027-01-01. [Issue #1025](https://github.com/melian-agent/melian/issues/1025), after [pull request #988](https://github.com/melian-agent/melian/pull/988). The maintainer ruled on 1 January 2027 that these are fixed in the next pull request, [recorded there](https://github.com/melian-agent/melian/pull/988#issuecomment-8289489593).

- **Removed text was asked about again after an upgrade.** A review made a record for each old report before it read the store it names. The report then had two records, and the answer in the store named only one. The review now reads that store first.
- **`melian dismiss` took an answer no review reads.** On a machine that reviewed nothing, an ordinary finding could be dismissed without `--records`. It is refused, as it already was where a review exists.
- **`melian dismiss` left out a warning.** It now warns of a report whose record is lost before it says there is no verdict to decide again.
- **Two tests passed without the code they name.** One now asserts that no review starts while a record cannot be saved. Two more assert that this machine's store is written first.

Each of the first three has a test that failed first.

The proof is in [the inventory](2027-01-01-issue-1025-planted-text-leftovers-mutants.json): 36 mutants in `packages/cli/src/commands.ts` and `packages/cli/src/shared-dismissal.ts`, each killed by a named test alone. Seven changes that Stryker does not make were run by hand too, and each fails a test. In a review: no save before it, and no read of the named store first. In a dismissal: no save, a save only where the store could be read, no copy before the save, and no warning where a shared store gave the verdict. In both: the two stores written in the other order.

## What the first reviews found

Codex's review found nothing. The others found three points on `30d14ae2b`, all fixed.

- **`melian dismiss --records` made the second record too.** Only the review had been put right. A person said the text was removed, and the next review asked again. The order that puts it right is below, under the third round.
- **A failed read after the answer was written did not say that it was written.** It does now.
- **No test warned of a lost report after a review that took its verdict from a shared store.** One does now.

## What the second round found

The first form of that fix made no record at all, and left it to the next review. The round showed what that loses: a report whose own record never landed, and which the named store lacks, stayed unsaved. Once its commit was gone from the clone, nothing waited for it. The command now saves it after the store's records are copied, with a test that failed first.

## What the third round found: one rule for the order

Saving after the answer had the order wrong again. A store that could not be read cost the report, and so did a full disk once the dismissal was written. Three rounds running had found a fault in when a dismissal saves, so the cases were not patched one at a time. The coordinator asked for the same. The rule, for `melian review` and `melian dismiss` alike:

1. Read the named store, if it can be read, and copy it here.
2. Save each report it does not hold.
3. Only then start the review, or write the dismissal.

Where the first step fails, the second still runs and the command stops. Where the second fails, nothing is answered. The tests try the store lacking a report, unreadable, unopenable and unwritable, for both commands. The cost is in [the decision](../decisions/2026-12-28-planted-text-holds-a-review-on-one-machine-too.md), under "What it gives up".
