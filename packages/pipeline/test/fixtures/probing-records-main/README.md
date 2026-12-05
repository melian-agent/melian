# Records main wrote for a level that probes, before a planner reported under a key of its own

`recorded.json` holds the records one range review exported, written by main at `6b35bc527`, the merge of [pull request #700](https://github.com/melian-agent/melian/pull/700), with fake models and a sandbox that runs probes unconfined. `trust-boundary` probes at `deep`. Its planner reports a finding from reading, `path-traversal`, and plans one attack. Its prober runs a probe that fails and reports a finding resting on it, `secret-exposure`. The verifier confirms both. No record was assembled by hand.

Both lens records say the run probed, `probe: true`, and hold both findings, each under the run's own source, `<version>@deep`: main's build reports the planner's and the prober's findings under that one key. The verification's claims and the account's producer name the same source.

`capture.mjs` throws, and writes nothing, when the review refused any tool call it scripted. An earlier capture had the planner report a rule the lens does not have, so its finding was refused and the fixture held the prober's alone.

[Issue #713](https://github.com/melian-agent/melian/issues/713) gives the planner a source of its own, `<version>@deep@planner`. The reopen test asks that today's reader still reads every one of these records, and the round they make.

`capture.mjs` follows `../probing-v10/capture.mjs`. To reproduce, copy it to the root of a worktree of `6b35bc527` with its own `npm ci --ignore-scripts`, and run `node --conditions=@melian-agent/source capture.mjs <absolute output directory>`.
