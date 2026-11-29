# A round's records are measured as exported, before its verdict

Status: the maintainer agreed on 2026-11-22, in the coordinator's session, [as relayed on issue #626](https://github.com/melian-agent/melian/issues/626#issuecomment-7071349353), to three choices. The relay carries only the records a round names, with triage and telemetry. A shared reason for "too large to record" joins the shared record's fixed list. The trim moves to the exported copy, on condition that the local output says when a round's shared copy was trimmed. Failing a batch past 8 MiB rather than trimming it is the coordinator's choice of approach on [issue #626](https://github.com/melian-agent/melian/issues/626), not a ruling; trimming the batch is [issue #631](https://github.com/melian-agent/melian/issues/631). Built for [issue #626](https://github.com/melian-agent/melian/issues/626).

Amends: [2026-11-20-guardrails-record-fits-the-store.md](2026-11-20-guardrails-record-fits-the-store.md), where the trim applies, what fails closed, and its known limits.

Amends: [2026-11-18-round-records-relay-after-main-moves.md](2026-11-18-round-records-relay-after-main-moves.md), the records a writer's batch may hold beside its round.

Amends: [2026-11-20-an-actions-round-shares-its-records-when-it-closes.md](2026-11-20-an-actions-round-shares-its-records-when-it-closes.md), that a host round still adds its records in batches as its tasks finish.

## Problem

Each check trimmed its own findings to fit the store's 4 MiB record limit as it formed its outcome. The review then exported records it built after the verdict was stored, so what was measured was not what was written.

Example: three guardrails checks of 3 MiB each fit the store one at a time, and the verdict stood as findings. The relay then refused the 8 MiB batch, and the round's records were lost. A lens record past 4 MiB, which no trim can shrink, made the store throw after the verdict was stored. And Biome's fixed sentences in the shared copy are longer than its local text, so a static check could pass the budget and export a record past the limit.

## Choice

- The adjudication commit builds the round's records from the findings it reads, after it clears a refused verifier's work, and measures each record and the batch exactly as exported, the dismissal records the round adds included. It reads and stores nothing else.
- `runCheck` no longer trims. Local findings stay whole, and the verdict is decided from them. `ReviewRecords.fittedCheck` trims the projected sightings to the room its record leaves, with `SightingBudget`, so a static finding's fixed sentences are measured as they are written. This reverses the bullet "The trim applies to the check's own findings". The shared verdict differs from the local one only in a trimmed finding's What, Why here and note. `RecordedRound` decides from the same IDs, severities, resolutions and places, so nothing blocks differently. Fingerprints already differ for every static finding, and only the local verdict's is read.
- A trimmed check carries a fixed note in its reason, and `melian review` and `melian findings` print it whether or not `--notes` is given.
- The round fails closed through a failed `records` check, never through a failed check's export. A check record that still passes `recordLimit` with every finding's detail left out, any other record past `recordLimit`, or a batch past the relay's 8 MiB adds that check to what adjudication decides from, with a fixed sentence. The batch's sentence names the bound and the batch's size. The round reads not reviewed on every host, no findings verdict is stored first, and the review exports nothing. The check itself still ran, and its local findings stay whole and still block.
- The review exports the set it measured, unchanged, only when adjudication decided from the findings version it measured. The walkthrough is decided after the verdict and the relay takes none, so it joins only a round that still fits with it.
- `recordTooLarge` joins `recordCodes`, which closes [issue #622](https://github.com/melian-agent/melian/issues/622). No check of this build fails with it, but a record a build since [pull request #623](https://github.com/melian-agent/melian/pull/623) wrote may, and a reader on another host now sees why. A record an earlier build wrote reads the reason as `unexpected`, as it did.
- A writer's batch holds the records its round names, triage and the round's telemetry. A host round no longer exports a lens run's early copy, with no check, as its lens ends: nothing read one, and it counted toward the 8 MiB batch. So a host round, like an Actions round, now adds its records in one batch when the round closes, and a cut host round shares nothing.

## What it costs

A check with 5 MB of guardrails findings keeps all of it in the review's local findings document, as before [pull request #623](https://github.com/melian-agent/melian/pull/623); a local document has no such limit. A round whose records together pass 8 MiB reads not reviewed until it is split, though each record would fit. A `melian records relay` reader sees no lens record until the round's own export, since none is written early, and a cut host round's successor reruns every lens it had finished.

The guardrails decision's three known limits are settled. The relay batch fails closed before the verdict, and the trim measures the projection, so neither a smaller nor a larger projection than the local findings misleads it.
