# Goldens lose the real defects a live pass found

[Issue #666](https://github.com/melian-agent/melian/issues/666): a live pass's unmatched findings scored as false, and the coordinator judged eleven of them real defects the goldens lacked. Each was checked against the golden's code. Where a golden-sized change could remove the defect without touching what the golden tests, its code changed. None was listed as an expectation: each listed one would have been a second defect beside the one the golden measures, and a clean twin would have needed it too.

Seven were removed from the code of six goldens, and each golden's README says what changed and why.

- `conventions-free-domain-function`: `commentLine` put `finding.file` into its link unencoded, so `src/a#b.ts` linked to `src/a`, and no test held such a path. It now encodes each segment, and a test holds a path with `#` and `?`.
- `design-identity-missing-input`, two defects. Its key joined the fields with a space, so two inputs whose fields split at a different space shared a key; it now keys by the fields as JSON. Its decision promised that a second review asks the model once, which a review running beside the first broke; in base and head it now promises reuse of a task an earlier review finished. The golden has no clean twin, though the issue named one.
- `design-reimplements-an-authority` and `-unsupported-gap`: `readHeader` split at the first `---` line ending in `\n`, so a CRLF header read as empty and a `---` rule in the body could read as a header. It now reads only a leading header, with either line ending. A quoted value and a list still come back as text.
- `durability-superseded-write`: `writeWalkthrough` ignored how its task ended, and returned an earlier walkthrough, or `""`, for an aborted task. It now throws unless the task completed.
- `tests-vacuous-test`: no test held a band whose drop equals its accept. It gains the test `tests-clean-covered` has, after the vacuous one, so its lines stay put.

Four were left out.

- `conventions-clean` and `design-contradicts-documented-decision-head-only-clean`: [issue #663](https://github.com/melian-agent/melian/issues/663) and [pull request #665](https://github.com/melian-agent/melian/pull/665) had already made both clean. `toTsv` is now for `cut` and `awk`, which run nothing a field holds, and the decision is a proposal a later pull request carries out.
- `trust-boundary-probe-round-environ-leak`: the round's `melian review "#$NUMBER"` reads the pull request again after the last check that it has not moved. The defect is real, and Melian closed it later with `--expect-base` and `--expect-head`. But the pinned CLI at `fc0d1755` lacks those flags, a later pin would remove the leak the golden measures, and listing it would make the clean twin unclean. Both twins' READMEs now say a run record counts it by hand.
- `tests-untested-behaviour`: a base range that spans a pure insertion counts as overlapping. The head's base branch applies the rule the base already applied to a head range that spans a pure deletion, so it is a convention the change kept, not a defect it added.

Every scripted golden still passes, `packages/evals/test/goldens.test.ts` 165 of 165, and the three snapshots whose cited lines changed were regenerated and read. A live pass should show the six repaired goldens' precision rise, with no finding on the removed defects.
