# Issue #836: the Docker decision's third fix pass

[The round on 6960fef43](https://github.com/melian-agent/melian/pull/838#issuecomment-7758984458) raised seven acknowledge findings on [the Docker workspace decision](../decisions-archive/2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md). The maintainer answered the two it left open on 2026-12-16, in the coordinator's session, and [the coordinator's brief](https://github.com/melian-agent/melian/pull/838#issuecomment-7759666112) set this pass:

- A round whose `runsc` install fails ends unreviewed and never falls back, by his answer "838 unreviewed". The section on rollout order had said it falls back. The fallback to sandbox-runtime stays for a trusted head where Docker on gVisor is unavailable before anything is installed.
- The rollout order rests on a "blocked by" link, which no code enforces. The decision now says what happens if [issue #780](https://github.com/melian-agent/melian/issues/780) lands first, by his answer "838 wording".
- A refused `runsc` entry's arguments, and the full adapter `kind`, are the host's text. A shared record and the round's comment carry a closed code and validated release fields instead, as [shared records carry no outside text](../decisions-archive/2026-11-16-shared-records-carry-no-outside-text.md) requires.

[The design](../design.md) changes its sentence on a round's fallback to match. Plan step 50 repeats none of the changed sentences.

No test reproduces a contradiction in prose, so this pass has no failing test first. The next round on the pull request stands in for one.

[The round on aa7288ac2](https://github.com/melian-agent/melian/pull/838#issuecomment-7823087280) found the same class once more: the decision had an image refused "naming each volume", and a volume's path is the image publisher's text. A refusal for the image's volumes, or for an unknown `Config` key, now records a closed cause, `image-volumes` or `image-config-key`, and only the local terminal names the volumes or the key, JSON-quoted. No test reproduces a gap in prose; the next round stands in for one.
