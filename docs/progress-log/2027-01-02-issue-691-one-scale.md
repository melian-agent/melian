# One severity scale

For [issue #691](https://github.com/melian-agent/melian/issues/691), by [the decision](../decisions/2027-01-02-one-severity-scale-by-harm.md). Built, and not yet compared with the old scale.

- **One place.** `severityQuestion` and `severityScale` in `packages/core/src/lens.ts` hold the words. The lenses and the verifier's instructions both read them from there.
- **The verifier's version list decides more than its words.** A changed instruction gives a new version, and `countedVersions` must list it, or no answer counts. Hundreds of tests failed at once until it did. Look there first.
- **A misleading message** is P2 when someone who believes it would do the wrong thing. The maintainer ruled so after the first build and before the comparison, and the words say it. That moved the verifier's version again, from one no record holds.
- **A new standing, `rerated`.** It drops a version's lowerings and keeps its refutations, since the scale says nothing of whether a defect is there.
- **A lens that may now report P3** no longer hears that a lower defect goes in at its lowest level. A test of a refused severity uses `nit`.
- **The tests lens's catch-all stays protected.** The maintainer ruled so on 4 December, and the new ruling lifts the floor for missing tests alone.
- [The inventory](2027-01-02-issue-691-one-scale-mutants.json) holds the mutants of the four files that decide what counts or needs a person. Each was killed by one named test at e52ffa0d1.
