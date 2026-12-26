# STORAGE-11. The walkthrough runs beside the lenses, two attempts

The walkthrough is a short account of what the change does, written by a model for the reader. It is on by default and shown folded. `publish.walkthrough.enabled` or `--no-walkthrough` turns it off. `melian review` starts it once the review has recorded its lens run, in `lensesStarted`. It waits for it before it closes storage. Only the task the index names writes or removes a walkthrough, in its own commit. `ReviewHarness.open` aborts every live walkthrough, and that costs no attempt.

There are two attempts (`maxWalkthroughAttempts`). A failed, empty or replaced task counts as one. Success clears the count, and `--rerun` resets it.

A walkthrough is stored under the key of its request. Publication posts only the one whose key the verdict names, else a fixed note.

Why: It helps a person understand the change. It stays folded, so the page stays quiet. Rounds idled 13 to 16 seconds on the walkthrough.

Decided: builder, with maintainer rulings of 2026-11-08, 2026-11-09 and 2026-11-12 in the builder's session, 2026-12-04 (cs) (the limit counts tasks) and 2026-12-26 (cs) (it stays, on by default, folded, and can be turned off); storage by request coordinator 2026-12-04

Serves: [promise 3](../promises.md), by staying folded.
