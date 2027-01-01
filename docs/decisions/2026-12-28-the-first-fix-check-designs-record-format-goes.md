# The first fix-check design's record format goes

Choice: core no longer knows version 5 of a lens record's payload, nor the `checks` field of a verifier's claim. It refuses both.

Amends: [a lens checks a fix, and the verifier confirms it](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), the lens payload's version 5 and the claim's `checks`
Amends: [a fix and its doubt share one finding key](2026-12-24-a-fix-and-its-doubt-share-one-finding-key.md), the rules for a lens's `checked` and `held` entries and for a claim's `checks`

Status: active, for [issue #961](https://github.com/melian-agent/melian/issues/961). It is the builder's proposal, which the coordinator accepted. It is not a ruling.

Why: the first design had a lens say "fixed" and a verifier confirm it. Version 5 held what the lens was shown, its "fixed" answers and what it restated, and `checks` named the lens record a claim judged. [The verifier now checks a fix itself](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), so nothing would ever write either. Yet every reader still allowed for both, about 160 lines of rules in core and the coverage reader.

**No stored record needs converting.** On 28 December 2026 `melian/state`, at `26d965744`, held 9,905 records. Its 6,810 lens records are at versions 1 to 4. None holds `handed`, `checked` or `held`, and no claim holds `checks`.

**The number 5 is free again.** No build ever wrote it, so the next version of the lens payload can take it.
