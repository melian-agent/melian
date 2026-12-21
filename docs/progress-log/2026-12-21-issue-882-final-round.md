# Answers to the full round on the convenience refusal

[Pull request #884](https://github.com/melian-agent/melian/pull/884), for [issue #882](https://github.com/melian-agent/melian/issues/882). The fourth pass, after [the third](2026-12-21-issue-882-resolved-refusal.md).

The full own-build round on `origin/main...b16a30a7e` ran for 13 minutes and cost $6.72. It raised two acknowledge findings and seven advisories.

## Acknowledge findings

- 56638d9491bc03f3: no test showed that a sibling whose name only begins with `_logs` still opens. The refusal test now opens `~/.npm/_logs2`. It passes, and fails with the refusal's `within` replaced by a case-blind `startsWith`, applied by hand.
- 855fc06466674283: the real test of `~/.npm` lost the assertion that the command ran, so it passed if the command never did. Its command now echoes `ran` after the write, and the test asserts it. Run as `nobody`, all 24 tests pass. With the command replaced by `true`, both cases fail with `expected '' to be 'ran\n'`.

## Advisories

- e7b9a9454ab49055 and 7cd2f3fad4992748: sandbox-runtime reopens a convenience directory only for an allowed read of that directory itself, not for one below it. `homeDirsNotReadDenied` asks that the read be at or below the denial and at or above the directory, which with the denial at the directory leaves only the directory. Rule case 2 had found the same. The decision and the comment now say so, and that Melian refuses a read below as a margin.
- 8497e842cc7724bc: the two real tests that set `HOME` now delete it on the way out when it was unset, instead of setting the string `undefined`.
- d4ebf2007a758256: the fake sandbox's `onWrap` field has a line comment, not TSDoc.
- 9b3a65f139a15208, 327ead81351d675a and 39aa12a085325af2: a long sentence in `docs/design.md` and one in the first progress entry are split, and that entry's title no longer carries a bare issue number.

Only the comment changed in source, and no guard. This pass owes no new mutants; the two proofs above are by hand.
