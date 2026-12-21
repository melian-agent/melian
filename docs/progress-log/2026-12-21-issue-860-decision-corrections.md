# Issue 860: the decision's corrections carried from pull request 857

[Issue #860](https://github.com/melian-agent/melian/issues/860), [pull request #871](https://github.com/melian-agent/melian/pull/871). The maintainer ruled on 2026-12-21, in the coordinator's session, "857 judge resolved url" and "857 wording to next". So the round of record on [pull request #857](https://github.com/melian-agent/melian/pull/857) left these corrections to this pull request's first text pass:

- Step 5 names and judges a `git:` store by the URL `git remote get-url` resolves, after git's `insteadOf` rewrites. It refuses a resolved URL that names no authenticated GitHub repository, and refuses a fetch that git resolves to another URL again. A test row holds both.
- A sighting that fell after its lens left the policy counts among a finding's open sightings.
- The stale test row that let a version 5 claim close sightings is deleted.
- "Why it cannot be replayed" now matches step 5: a plan at an older store commit holds only while no record of the changeset has landed since.
- A round whose store has no `melian/state` branch yet is a full round with `basis: null`, and the relay and readers read it as one. A test row holds that.
