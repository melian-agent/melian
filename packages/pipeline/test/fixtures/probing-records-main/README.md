# Records main wrote for a level that probes, before a planner reported under a key of its own

`recorded.json` holds the records one range review exported, written by main at `6b35bc527`, the merge of [pull request #700](https://github.com/melian-agent/melian/pull/700), with fake models and a sandbox that runs probes unconfined. `trust-boundary` probes at `deep`. Its planner reports a finding from reading and plans one attack; its prober runs a probe that fails and reports a finding resting on it; the verifier confirms. No record was assembled by hand.

Both lens records say the run probed, `probe: true`, and hold one sighting each, under the run's own source, `<version>@deep`: main's build reports one finding per ID under that key, whichever of the two reports it selected. The verification's claim and the account's producer name the same source.

[Issue #713](https://github.com/melian-agent/melian/issues/713) gives the planner a source of its own, `<version>@deep@planner`. The reopen test asks that today's reader still reads every one of these records, and the round they make.

`capture.mjs` follows `../probing-v10/capture.mjs`. To reproduce, copy it to the root of a worktree of `6b35bc527` with its own `npm ci --ignore-scripts`, and run `node --conditions=@melian-agent/source capture.mjs <absolute output directory>`.
