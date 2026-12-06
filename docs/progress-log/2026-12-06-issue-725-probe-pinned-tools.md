For [issue #725](https://github.com/melian-agent/melian/issues/725), a probe can now run the pinned tools Melian has fetched, such as Enola, when the base policy names them under `probe.tools`. The maintainer allowed it on 2026-12-06, in the coordinator's session; [the decision](../decisions/2026-12-06-probes-run-pinned-tools.md) records the ruling, the coordinator's base-only condition, the seven changes and the four policy paths.

The review reads each tool once from one checked read of its cached archive and records the executable's SHA-256. Each probe copies the tool, read-only, into its own scratch from a fresh read checked against that digest, and puts it first on `PATH`. The probe reads nothing of the cache. Two new probe-gap causes, `tool-unavailable` and `tool-unverified`, name what failed.

Commits: `dfebd007a` core's `probe.tools` key; `fa21e0162` `ToolCache.member`; `96614106c` `ProbeTools` and the copy in `Probe.open`; `b302fd816` the review's provisioning, the key and the gap causes; `55f5172b4` `melian probe`; `05ac017f2` the containment step; `6ff3122d6` a wording test; `f12079876` the version bumps; `da6cce37d` the real-sandbox test.

Each change started with a failing test. The review's pinned-tool tests failed 9 of 11 before the code, the two that passed being the cases with no tool, and passed after. The CLI's failed 3 then passed 42; the containment script's failed 6 then passed 104. The reopen test failed 2 with the bumps reverted and passed 3 with them.

The real-sandbox test ran under bubblewrap in a cloud container with `MELIAN_PROBE_SANDBOX=1`. The tool ran by name from `<scratch>/tools`. Write, append, truncate, unlink, `chmod`, a symlink beside it and a file created beside it each failed with `EROFS`; a rename out, a rename over and a hard link into `run` each failed with `EXDEV`. Every path under the cache read as absent. The copy kept its digest, and `close()` removed the scratch, which as root proves less than CI's non-root run.

Stored shapes: the lens task moved from version 10 to 11, `LensDocument` from 1 to 2 and the probe-rerun task from 1 to 2, each with an identity migration. `test/fixtures/probe-tools-previous/` holds a store main's code wrote, and `probe-tools-reopen.test.ts` reopens it. [Pull request #734](https://github.com/melian-agent/melian/pull/734)'s branch bumps none of these.

Open questions:

- The `ProbingDocument` keeps version 3 for its optional `unverified`. An older build would ignore it, but the lens task's bump already stops an older build from running that prober.
- The verification task keeps version 7. It reads the reruns, which carry the environment, and the rerun task's bump stops an older build there.
- The review provisions tools with no GitHub token, while `melian probe` passes its environment's.
- The prober is not told which tools it has; that line waits for #734.
- Adding `probe.tools` to Melian's own `melian.yaml` switches the feature on here, and waits for the maintainer.
