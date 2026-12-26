# STORAGE-28. A coverage plan is a cache that names what it was computed from

**Writing one.** `melian coverage <three-dot range|#pr> --plan <file>` writes what is still owed, as canonical JSON. The plan names the changeset, base, head, sorted merge bases, policy commit, tier and floor, the record store and every record read. For each lens variant and file it gives the owed level, the reason and the records that cover it. It lists every finding that stands or has an open sighting, with `open` (sightings by lens record and finding hash) and `advice`. It is version 3.

A finding with an open sighting is undecided, whatever else the plan says. A reader refuses a version it does not know. The command refuses a two-dot range, a change with no merge base, a path that exists and a path in the checkout.

**Using one.** `melian review --plan <file> --expect-plan <sha256> --owed-from <store>` trusts nothing in the plan. Before any probe, check or lens, it checks the hash, the form and the schema, and each field against what it works out itself. Then it rebuilds the answer from the store at the plan's commit, and refuses unless the bytes match. The plan's commit must be the tip or its ancestor. The tip must hold exactly the changeset's records that commit holds. A refusal ends the review not reviewed.

Why: A user could edit a row to `owed: false`, hash the file and pass that hash. A plan for one head must not steer another's round.

Decided: maintainer 2026-12-13 (no merge base refused) and 2026-12-15 ("808 truncated read"), both (cs); the records-still-there rule, the version bump and naming the repository coordinator; rest builder

Serves: [promise 7, 13](../promises.md).
