# One severity scale, by the harm a defect does

Amends: [2026-11-28-lenses-report-every-real-defect.md](2026-11-28-lenses-report-every-real-defect.md), the severity scale, and that a shipped lens keeps a list of its own

Amends: [2026-10-17-trust-floor-exact-rule.md](2026-10-17-trust-floor-exact-rule.md), the protected claims of the tests lens

Amends: [2026-12-04-trust-floor-holds-the-trust-lenses-catch-alls.md](2026-12-04-trust-floor-holds-the-trust-lenses-catch-alls.md), that every claim of `lens.tests` is protected; its catch-all still is

Amends: [2026-12-27-a-verifiers-answer-outlives-its-instructions.md](2026-12-27-a-verifiers-answer-outlives-its-instructions.md), the standings a listed version can have: `rerated` loses its lowerings alone

Status: the scale was ruled by the maintainer on 2027-01-02, in the coordinator's session, [recorded on issue #691](https://github.com/melian-agent/melian/issues/691#issuecomment-8296864952): "All as recommended". When a misleading message is P2 is his ruling of 2027-01-03 (UTC+11), in the same session, [recorded there too](https://github.com/melian-agent/melian/issues/691#issuecomment-8313021631): "Serious if acting on it goes wrong". The rule `untested-safeguard` is [the coordinator's choice](https://github.com/melian-agent/melian/issues/691#issuecomment-8301196726), from the builder's proposal. It goes live only after both scales are compared on the same changes.

## Problem

Each lens carried a severity list of its own, and the verifier judged by another. The lists rated mostly by how often a failure happens; the common scale rated by the harm.

Example: `correctness` called code that will not compile P0, and the common scale called it P1. `tests` called any missing test P2, and the common scale called it P3. So the verifier lowered it, and the trust-floor minimum still asked a person to answer it. In 249 recent rounds, 159 of the tests lens's 234 findings that asked for an answer were rated P3.

The verifier's own words also left out most of P2. On [pull request #1027](https://github.com/melian-agent/melian/pull/1027) a blind judge found five real P2s. Melian found four, the reviewers rated all four P2, and the verifier lowered each to P3, as [the count on issue #691](https://github.com/melian-agent/melian/issues/691#issuecomment-8302217080) shows.

Reviewers also rated too high. Of 48 P1s since 1 January, the verifier lowered 44, and judges who were not told so [agreed in 43](https://github.com/melian-agent/melian/issues/691#issuecomment-8302279957). `design` and `durability` wrote 38 of them, mostly for a crash or a race at one moment. So the words for P1 and P2 name such a case as P2.

## Choice

1. **One scale, by harm, for an input or state that could really happen.** P0: in ordinary use, it loses or corrupts stored data, leaks a secret, or runs an outside party's code. P1: in ordinary use, merged code does the wrong thing for its users. P2: it does so only in a rare case, such as a crash between two steps or two runs at once; or a message it gives would lead someone who believes it to do the wrong thing; or the change weakens a safeguard. P3: nothing that runs is wrong. What an outside party can send on purpose counts as ordinary use.
2. **No shipped lens carries a list.** What one kind of defect needs said sits in its rule's description. The lenses that stopped at P2 may now report P3.
3. **An ordinary missing or weak test, and an outdated document, are P3.** Each is P2 when it covers code that guards trust or stored data.
4. **`untested-safeguard` is the tests lens's rule for that second kind,** whatever shape the gap takes, and when the lens cannot tell. The trust floor protects it. It no longer protects the tests lens's other rules, except its catch-all, `melian/other-defect:tests`.
5. **The verifier reads the reviewers' scale word for word,** from `severityScale` in core. It lowers a claim only when the scenario meets the words of the level below and not those of the level it has.
6. **The review-of-record brief names the same scale,** so that comparisons rate alike.

## Why

- Code cannot tell an ordinary missing test from one that guards trust. Without a rule of its own, a verifier could lower the second to advice with nobody asked.
- A lens names the kind of gap, as it names every other kind. A misnamed one costs an answer nobody needed, or an advice line in place of a question, and the verifier's correction says so.

## What this gives up

- A lens that now rates a defect P3 itself, in place of P2, asks nobody: the floor holds only a claim that was lowered or refuted. That includes the trust-boundary lens. The comparison checks for it.
- A missing test that was dismissed under the old rule can come back once under `untested-safeguard`, since a finding's ID holds its rule.
- Every shipped lens's version changes, and the verifier's, so each open pull request is read once more. The earlier verifier versions are `rerated`: their lowerings no longer count, since some were wrong, and the verifier is asked again. Their refutations still count, since the scale says nothing of whether a defect is there.
- A repository's own lens may still define levels in its text. Melian doesn't check them against the scale.
