# FINDING-15. One register for every finding

`docs/guidelines/findings.md` sets the parts of each finding and how it is written. `language` is `en-AU`, `en-GB` or `en-US`, default `en-AU`. Only the root `melian.yaml` sets it, and it stays outside every key. Emojis live in one table module only, as `\u{...}` escapes. `output.emoji` and `publish.emoji` stay outside reuse keys.

Why: Melian's findings ran 174 to 393 words against 53. Outside reviewers' findings that quoted the repository's own rule were accepted 18% of the time, against 4%.

Decided: maintainer (accepted 2026-10-24)

Serves: [promise 2](../promises.md).
