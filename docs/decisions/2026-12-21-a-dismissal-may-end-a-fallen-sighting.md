# A dismissal may end a fallen sighting

Amends: [the fixed-finding decision](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), that a dismissal does not end a fallen sighting's debt

Status: the maintainer's answer of 2026-12-21, "805 dismiss a fallen sighting", given in the coordinator's session and [recorded by the coordinator on pull request #857](https://github.com/melian-agent/melian/pull/857#issuecomment-7898127935).

## Problem

The fixed-finding decision says a dismissal does not end a fixed finding's debt, since a dismissal applies only to a standing sighting and a fixed finding's sighting has fallen. Some fallen sightings have no other way out. Say a lens is removed from the policy, and then a file it found a P1 in changes. The sighting falls, no variant of the lens is left to report it again or run the fix check, and the finding reads not reviewed on that pull request for good.

## Choice

A dismissal may name a fallen sighting by its lens record and finding hash, and it then ends that sighting's debt while the sighting's cited entries are what they were at the head the dismissal was made on. Any later change to them ends it, so a dismissal made for one edit never waives another. The dismissal names that head, as every dismissal names its revision, and the reader derives the entries from git, so no field is stored for them; [issue #889](https://github.com/melian-agent/melian/issues/889) settles the dismissal's shape. Once its cited entries match its record again, the sighting stands, and the dismissal no longer applies: it needs a claim or a dismissal that applies to a standing sighting. So the rule fails closed when a file is restored. `melian dismiss` writes such a dismissal for any open fallen sighting, whether or not the finding also has a standing sighting. A standing sighting of the same finding is untouched by it, and still needs its own claim or dismissal. The reader applies it to the sighting it names alone, so a dismissal naming another sighting ends nothing. [The owed-only round decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md#a-finding-no-verifier-can-judge) sets out the reader's rules.

Everything else the fixed-finding decision says stands. A re-sighting by the same variant that no applying claim refutes still ends the debt, as does the fix check of [issue #855](https://github.com/melian-agent/melian/issues/855), and a true revert still takes the file out of the change.

## What this gives up

A person can end a fixed finding's debt by hand, without the lens or the check saying the finding is gone. The dismissal names the exact sighting it ends and is a shared record, so the act is visible and attributable, as every dismissal is.
