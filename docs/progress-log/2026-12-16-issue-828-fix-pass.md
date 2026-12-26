# Issue #828: fix pass after four reviews

[Pull request #837](https://github.com/melian-agent/melian/pull/837) had four reviews at b181aad42. Codex's adversarial review found nothing.

The host's own-build round raised finding 758c686634204f65, and the Actions round raised 8f89ff7cefeab364. Both are the same acknowledge finding: no test showed that a record's version names its variant before the digest it was shown under. Commit 542a39bb9 adds that test. It passes at the head and fails with the two lookups exchanged.

The review of record found that the reader's rules decision did not record the new attribution rule. Commit b95012bd6 adds [the variant decision](../decisions-archive/2026-12-16-a-sighting-belongs-to-one-lens-variant.md), which amends it, and links it from `docs/design.md`.

No source changed, so no mutant is owed. The gate passed at b95012bd6: 472 test files and 14,783 tests.
