# A confirmed fix check retires the trust floor for a fallen sighting

Amends: [a verifier cannot clear a protected objection without a maintainer](2026-10-17-trust-floor-exact-rule.md), for a fallen sighting a fix check confirmed only
Amends: [the trust floor holds every catch-all claim of the checks it names](2026-12-04-trust-floor-holds-the-trust-lenses-catch-alls.md), for a fallen sighting a fix check confirmed only
Amends: [delta review is a chain of reviewed ranges](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 3's "so a protected claim keeps its trust floor", for a fallen sighting a fix check confirmed only

Choice: when a lens checks a fallen sighting and says it is fixed, and the verifier confirms that by refuting the earlier finding, the sighting closes and its lens's debt ends, as [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md) sets out. That holds for a sighting of every kind the trust floor protects: a `lens.trust-boundary`, `lens.trust-boundary-probes` or `lens.tests` claim, catch-all included, and any `untested-behaviour` or `melian/injection-attempt` claim. No maintainer read is owed for it. The floor is unchanged for everything else, a standing sighting the verifier lowers or refutes included: that still resolves at no less than `acknowledge`.

Why: the maintainer ruled on 2026-12-21, in the coordinator's session, "855 check retires floor", recorded by the coordinator on [pull request #868](https://github.com/melian-agent/melian/pull/868#issuecomment-7898807792). He chose it over keeping an acknowledge read owed for a confirmed check of a protected finding, which the builder and the coordinator recommended.

What it gives up: the floor exists because verifiers have wrongly refuted real trust findings. Example: a `lens.trust-boundary` P1 reports a sandbox escape. The author changes a cited file, so the sighting falls. The checking lens is wrong and says "fixed", and the verifier, persuaded by the changed code, agrees. The finding closes, and nobody reads it. A level with `verify: false` cannot answer "fixed", so every such closure has a verifier's agreement behind it, and only that.
