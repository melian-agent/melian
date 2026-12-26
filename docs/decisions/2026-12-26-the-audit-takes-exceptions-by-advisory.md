# TOOLING-16. The audit takes exceptions by advisory, never for a shipped dependency

`scripts/check-audit.mjs` takes severity from npm. It blocks every advisory at high or above, or of unknown severity, unless `.audit-exceptions.json` names its GHSA ID with `id`, `reason` and `added`. One that `npm audit --omit=dev` reports blocks regardless. Only GitHub advisories can be excepted, and only where no fixed release exists.

Why: An advisory with no fix, on a dev dependency, failed `main` and every pull request on 2026-11-17.

Decided: maintainer 2026-11-18 (cs)

State: built (the exception list is empty today)

Serves: none; it says how the team works.
