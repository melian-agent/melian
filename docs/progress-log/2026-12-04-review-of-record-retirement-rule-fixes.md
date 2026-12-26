# Fix pass: when Melian replaces the review of record

The maintainer ruled on 2026-12-04, in the coordinator's session, on seven changes that the three reviews of the first reviewed head called for. [The decision](../decisions-archive/2026-12-04-when-melian-replaces-the-review-of-record.md) now counts a missed P0 under condition 2 and defines the independent-review exception by behaviour. It measures recall over both shadow reviewers and amends [the shadow rule](../decisions-archive/2026-10-06-shadow-retirement-merged-window.md). It ties conditions 3 and 4 to the round at the first reviewed head and exempts policy notices from condition 3. It measures a pull request that changes how Melian reviews from its own build's round, and has the review of record read none of Melian's or Codex's findings during the window.

The brief change itself is a second pull request, not this one. Each change is its own commit. No code changed, and no file here guards trust or durability.
