A lens run's delivery now stamps a file with a policy digest only when the run reviewed that file under the file's own policy, for [issue #770](https://github.com/melian-agent/melian/issues/770), which blocks [issue #762](https://github.com/melian-agent/melian/issues/762)'s reader.

Before, `deliveryOf` in `review.ts` stamped each file a run read with the file's digest for any lens of the run's name. Three runs got a digest they never ran under:

- The root `reading` lens read `services/pay/b.ts`, which a nearer `services/pay` variant of `reading` reviews. The file was stamped with the variant's digest.
- A nearer `services/pay/melian.yaml` moved `reading` to the light tier. The root run, on heavy, was stamped with the light tier's digest.
- A nearer `melian.yaml` routed the heavy tier to another model. The run, on the root's model, was stamped with the nearer file's digest.

Once the reader lands, each would count the file as covered by a review it never had. All three are tests in `verification.test.ts`, and each failed on 38a3473d4 with `services/pay/b.ts` stamped, then passed (cafd55ad7).

- `FilePolicies.digest` takes the lens, not its name, and returns the file's digest only when the lens the file's own policy selects by that name has the lens's version. The version names the variant and how its configuration tunes it, so both of the first two cases fail it.
- `FilePolicies.stamp` also requires that the review's configuration routes the lens as the file's own does. `FilePolicies.read` takes that configuration; the review passes the configuration it was given, never the one its plan rewrote, and `melian coverage` passes the root configuration it already loads.
- `PolicyDigest` hashes the lens's name and scope. So no digest written before this change equals one written after: a record that [pull request #767](https://github.com/melian-agent/melian/pull/767)'s code stamped reads as owed for `digest`, which the rewritten `fixtures/coverage-v1` reopen test showed before the fixture was recorded again.
- The identity guideline's covered-file, delivery and policy-digest rows say so.

The mutation inventory is [2026-12-12-issue-770-policy-digest-from-run-mutants.json](2026-12-12-issue-770-policy-digest-from-run-mutants.json), enumerated at cafd55ad7. It lists 25 mutants and claims the 18 in `policy-digest.ts` and `review.ts`, the files that guard trust or durability; `file-coverage.ts` changed one argument and has no mutant. A scratch runner applied each claimed mutant at cafd55ad7, checked the replaced text, and ran its named test alone, unmutated first: all 18 passed unmutated and failed mutated. Three are killed by tests this change adds, and 15 by existing tests.


Codex's adversarial review found that the review passed `FilePolicies.read` its planned configuration. `ReviewPlan.routes()` drops each tier's `accept`, which the digest hashes, so a planned run under a route with `accept`, as every CLI review on Melian's own routes is, would have stamped every file `null`. The test "states the policy for an unchanged file a planned run read under a committed route that accepts models" in `verification.test.ts` failed on 37a4651cb with `src/a.ts` stamped `null`, then passed once the review passed its own configuration.

`melian mutants list 37a4651cb...191fbe55f --claims-in packages/pipeline/src/review.ts --json --all` lists no mutant in `review.ts`: the changed line is a property read. Its one mutant is a recorded hash in the generated `code-hashes.ts`, which guards neither trust nor durability. Reverting the line is the mutant that matters, and the test above, failing on 37a4651cb, is its kill.

Codex's second review, at 939f7eec4, found that a file renamed from a folder the root lens reviews into one with its own variant of that lens selects both variants. `FilePolicies.read` kept one entry per path and lens name, so the second variant overwrote the first, which then had no digest, and `Coverage.owed` would have failed reading it. The entries are now keyed by the lens's name and version, and the version hashes the scope, so each variant keeps its own. The test "gives each variant its own digest when a rename moves a file under a nearer variant of the lens" in `file-coverage.test.ts` failed on 939f7eec4 with the root variant's digest `undefined`, then passed.

`CoverageDocument.records` still keeps one record per lens name and file, so the two variants share one record. The one whose digest the record does not hold reads as owed for `digest`, which fails closed: [issue #762](https://github.com/melian-agent/melian/issues/762)'s reader should know of it.

The rename fix's inventory is [2026-12-12-issue-770-policy-digest-from-run-rename-mutants.json](2026-12-12-issue-770-policy-digest-from-run-rename-mutants.json), enumerated over 939f7eec4...54046652e with `--claims-in packages/pipeline/src/policy-digest.ts`. It claims all 8 mutants there; the ninth is a recorded hash in `code-hashes.ts`. A scratch runner applied each, checked the replaced text, and ran its named test alone, unmutated first: all 8 passed unmutated and failed mutated. The optional chain in `digest()` first survived every test, since none asked for a version the file does not select; the rename test now asks, and kills it.
