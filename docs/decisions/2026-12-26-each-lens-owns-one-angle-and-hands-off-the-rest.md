# LENS-4. Each lens owns one angle and hands off the rest

Each built-in lens owns one angle and names its neighbours:

- a deleted trust check is `trust-boundary`'s;
- a deleted assertion is `tests`';
- a wrong value on a new line is `correctness`'s;
- a deleted guard is both `correctness`'s and `removed-behaviour`'s.

**Hand-offs.** A hand-off names the neighbour's focus. It holds only in files the neighbour reviews. Those are listed as data, at most 40 files and 4 KiB. Past that the list is left out, and the record names the neighbour. A lens still reports a neighbour's defect it meets.

**When a lens may report:**

- `trust-boundary` reports that something controls its own judge, or fails open, only when attacker input demonstrably reaches a trusted result, "never because a comment or name the change wrote says who controls the input". It leaves alone the ordinary running of the change's own tests, test runner, plugins and build configuration.
- `removed-behaviour` accepts a removal as meant only when the base or `design.md` says why.
- `tests` reports a missing test only where the repository tests that code or its neighbour.
- `conventions` reports a standards breach only when it can quote the rule word for word.

**Fakes belong to `tests`.** Its rule `fake-answers-unasked` covers a fake, stub or scripted reply that the change adds or edits. It reports one that answers a question the real request never asks, or relies on an input the request never carries. It is reported once, at the fake, never also as `vacuous-test`. It cites the line that builds the request as `context`.

Why: Two lenses on one defect halved precision. [PR #116](https://github.com/melian-agent/melian/pull/116)'s verifier was never shown the severity it was asked to lower, and every test of a lowering was scripted.

Decided: not recorded; the 2026-11-28 change is the maintainer's (see [LENS-2](2026-12-26-a-lens-reports-every-real-defect-melian-derives-the-rest.md))

State: built (golden `tests-fake-answers-unasked`)

Serves: [promise 3, 18](../promises.md).
