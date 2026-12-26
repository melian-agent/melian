# STORAGE-29. Each sighting of a finding is closed on its own

A sighting stands while the code it cites is unchanged, and falls when that code changes. It is open until something closes it. A finding is decided only when every open sighting is closed: each that stands, and each fallen one still owed a check. While one is open, the review is not reviewed. When dismissals close every one, the finding reads dismissed. Otherwise it reads verified if any closing claim confirms it or finds it plausible, else refuted.

**A claim closes a sighting** only when all of these hold. A claim here is a verifier's judgement.

- its `from` names that sighting's lens record and finding hash;
- it names its source;
- the files it rests on are unchanged;
- the committed verifier route accepts its model;
- its verifier version is the present one.

A claim with no `from` (version 5 of the record or earlier) closes none, so its findings are asked again once.

**A probing sighting** is one the prober reported. It is closed only by a claim whose `probed` names its own record. That is a verifier that was shown its own probes, in its own round or one that reused its run. No later probe of the same finding ID counts. Otherwise only a dismissal closes it, or a probe planned for this very report ([issue #922](https://github.com/melian-agent/melian/issues/922); decided, not built). If its code changes, [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md) says what more ends it.

**A lens the team removed.** Its earlier findings are to become advice: they stay visible and hold no pull request (decided, not built, [issue #861](https://github.com/melian-agent/melian/issues/861)). Removed means that the base's tier runs no lens of that name, or that no folder of the base defines one. A lens the base still has, but no longer for the finding's file, is not removed, and its findings still hold. A change cannot remove a lens for itself, since lenses come from the base. A report of planted text still waits for a person. On `main`, a finding whose lens no longer covers its file stays open in either case, even after the file changes, until a dismissal; no claim closes it and no verifier is asked.

The reader works out which lenses cover each such file, inside the change or not, from the policy commit alone. When unsure it reads not reviewed.

**A dismissal of a fallen sighting** names it by record and hash. It ends the debt while the entries the sighting cites are what they were at the dismissal's head. Any later change ends it, and a restore makes the sighting stand again.

**A finding's key.** Core's `FindingKey.of(record, stored)` is the one function that names a report, for claims, checks and doubts alike.

Why: A finding's ID leaves out its scenario, so a refutation of a P3 text once closed a P0 nobody judged.

Decided: maintainer, all (cs): 2026-12-20 ("805 drop fresh probes"), 2026-12-21 ("805 one rule per sighting", "805 judgement by version", "805 dismiss a fallen sighting"), 2026-12-24 ("one code for finding keys"), 2026-12-26 ("Removed lens advises", which replaces the rule that such a finding stays open); that planted text is outside it, what counts as removed, and that a probe answers a probe, coordinator 2026-12-26; rest builder

State: built, but no dismissal of a fallen sighting until [issue #889](https://github.com/melian-agent/melian/issues/889)

Serves: [promise 4, 6, 13, 14](../promises.md).
