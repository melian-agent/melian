# FINDING-8. The trust floor: a verifier cannot clear a standing protected claim

Some findings are too important for a model to wave through. Two kinds of claim are protected:

- every claim, catch-alls included, from a check in core's `trustFloorChecks`: `lens.trust-boundary`, `lens.trust-boundary-probes` and `lens.tests`;
- any lens's claim under `untested-behaviour` or `melian/injection-attempt`.

A repository's lens that extends one of these under another name is not protected, apart from those two rules, until a decision adds it.

If the verifier lowers or refutes a protected claim, the claim keeps the outcome it would have had if confirmed at its reported severity, capped at `acknowledge`. The floor changes only what the claim asks for. A lowering it holds still shows, as "P3, lowered from P2". Melian prints: "Trust floor: acknowledge required; maintainer dismissal needed."

**One exception.** A sighting falls when the code it cites changes. When the check in [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md) then closes it, no maintainer's read is owed, whatever its kind but an injection. The check needs two looks. The verifier, shown the earlier finding and what changed, says it is gone. And the lens that found it has read the file again whole, in a finished run, and did not report it. A sighting that still stands and that a check closes still owes the read.

**With one look, the floor holds.** In a file the change does not touch, no lens is asked to read again, so only the verifier has looked. A protected finding there keeps an `acknowledge` for a person, with the verifier's reason beside it. A dismissal answers it.

Why: On [PR #125](https://github.com/melian-agent/melian/pull/125) the verifier lowered a real trust P2, and two valid trust P1s were refuted on [PR #98](https://github.com/melian-agent/melian/pull/98).

Decided: base floor coordinator ([PR #144](https://github.com/melian-agent/melian/pull/144), ratified); maintainer added the probing lens (2026-11-16) and catch-alls (2026-12-04), and ruled the exception 2026-12-21 (cs), "855 check retires floor", over the coordinator's advice; what the check is 2026-12-26 (cs), "Checker plus reread"; the standing-sighting reading, and that the floor holds with one look (2026-12-26), coordinator

State: built, except for the check. On `main` the reader's half follows the older form, in which the lens answers "fixed" and the verifier confirms it, and nothing writes a check yet. The new form is decided, not built (issues [#895](https://github.com/melian-agent/melian/issues/895) and [#896](https://github.com/melian-agent/melian/issues/896))

Serves: [promise 14, 16, 18](../promises.md).
