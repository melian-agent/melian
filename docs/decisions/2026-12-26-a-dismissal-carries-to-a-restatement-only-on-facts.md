# FINDING-11. A dismissal carries to a restatement only on facts

A restatement is the same complaint reported again in other words, so under another ID. Finding N takes on the dismissal of an earlier finding D only when all of these hold:

- D is a person's own dismissal, still standing, with a recorded severity. It was not itself taken on from another.
- N and D have the same rule and file. There is no rename, no report from a static check or guardrail, and neither is `melian/injection-attempt`.
- [FINDING-20](2026-12-26-a-dismissal-holds-only-while-the-lines-it-cites-are-untouched.md)'s first two conditions and [FINDING-5](2026-12-26-a-findings-trigger-decides-whether-its-dismissal-reopens.md)'s trigger hold for D now.
- Every changed hunk that proves N's cause is one D was dismissed with.
- Every region N cites overlaps one of D's, mapped to now, and is untouched since D's revision.
- The verifier answers `same` for every claim. It is never shown D's reason.
- N's severity before any lowering is at most D's.

A restatement is only proposed, and stays live, when the trust floor protects any of its claims, or when its severity is above D's. It then names D, and one `melian dismiss` accepts it. An inherited dismissal is stored with `melian` as its dismisser and the root's ID, so no record says a person dismissed it. Each finding names one root at most, the one dismissed last. A reader of shared records takes on nothing.

Why: [PR #282](https://github.com/melian-agent/melian/pull/282) raised one gap three times under three IDs.

Decided: maintainer 2026-11-08 ([issue #315](https://github.com/melian-agent/melian/issues/315)), 2026-11-09 ([PR #344](https://github.com/melian-agent/melian/pull/344), [PR #341](https://github.com/melian-agent/melian/pull/341)) and 2026-12-21 (cs), "807 restatement keep overlap"

Serves: [promise 4](../promises.md).
