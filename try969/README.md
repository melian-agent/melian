# Findings to judge, for issue 969

Not for `main`. `findings.json` holds 69 findings on seven past changes. They come from two versions of the same reviewer, mixed. Each has a random label, `F-…`, and the file does not say which version raised it. The builder holds the list of which is which until every verdict is in. Its sha256 is `956e6f068860f186179baa80e2f440a4e9bbebd58624de187ee02644d278a12a`, so it cannot be changed afterwards.

Please do not look up the original reviews, their comments or their shared records: they would give the source away.

## What to decide for each

Check the code at the finding's `head` commit, against its `base`.

- **verdict**: `real`, a true defect or a true breach of a written rule; `arguable`, true but a matter of taste or too slight to act on; or `noise`, wrong or already handled.
- **severity**, for a real one: `serious`, if it is wrong behaviour, a lost or untested guarantee, or a document that would mislead someone acting on it; otherwise `minor`. Judge it yourself: the finding's own `severity` is only its reviewer's view.
- **same**: the label of the first finding in the file that reports the same problem, or null. Two that share a rule but name different places are the same problem only if one fix answers both.
- **reason**: one line.

## Form

A JSON array of `{ "id", "verdict", "severity", "same", "reason" }`, one for each finding, with `severity` null unless it is real.
