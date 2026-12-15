# Remove `Manifest.allowSkip`, which nothing called

[Issue #824](https://github.com/melian-agent/melian/issues/824).

`Manifest.allowSkip(name)` let a caller add a skip that the review may pass with, outside `TierAccount`, where those skips are derived. Nothing called it, in source or in tests. The design review for [issue #810](https://github.com/melian-agent/melian/issues/810#issuecomment-7722838071) found it, and the maintainer ruled on 2026-12-15, in the coordinator's session, to remove it in a pull request of its own.

The method is gone, and the manifest's list of allowed skips is now read-only: the constructor sets it and nothing changes it. [The core guideline](../guidelines/core.md)'s `Manifest` row no longer lists it; Codex's adversarial review found that row, which the first commit missed. A historical line in `docs/spikes/enola-coverage.md` still names the method; it records what a past measurement saw and stays as written.

No mutant to prove: removing a method no one calls leaves no line for a mutant to change.
