For [issue #725](https://github.com/melian-agent/melian/issues/725), a probe can now run the pinned tools Melian has fetched, such as Enola, when the base policy names them under `probe.tools`. The maintainer allowed it on 2026-12-06, in the coordinator's session; [the decision](../decisions-archive/2026-12-06-probes-run-pinned-tools.md) records the ruling, the coordinator's base-only condition, the seven changes and the four policy paths.

The review reads each tool once from one checked read of its cached archive and records the executable's SHA-256. Each probe copies the tool, read-only, into its own scratch from a fresh read checked against that digest, and puts it first on `PATH`. The probe reads nothing of the cache. Two new probe-gap causes, `tool-unavailable` and `tool-unverified`, name what failed.

Commits: `dfebd007a` core's `probe.tools` key; `fa21e0162` `ToolCache.member`; `96614106c` `ProbeTools` and the copy in `Probe.open`; `b302fd816` the review's provisioning, the key and the gap causes; `55f5172b4` `melian probe`; `05ac017f2` the containment step; `6ff3122d6` a wording test; `f12079876` the version bumps; `da6cce37d` the real-sandbox test.

Each change started with a failing test. The review's pinned-tool tests failed 9 of 11 before the code, the two that passed being the cases with no tool, and passed after. The CLI's failed 3 then passed 42; the containment script's failed 6 then passed 104. The reopen test failed 2 with the bumps reverted and passed 3 with them.

The real-sandbox test ran under bubblewrap in a cloud container with `MELIAN_PROBE_SANDBOX=1`. The tool ran by name from `<scratch>/tools`. Write, append, truncate, unlink, `chmod`, a symlink beside it and a file created beside it each failed with `EROFS`; a rename out, a rename over and a hard link into `run` each failed with `EXDEV`. Every path under the cache read as absent. The copy kept its digest, and `close()` removed the scratch, which as root proves less than CI's non-root run.

Stored shapes: the lens task moved from version 10 to 11, `LensDocument` from 1 to 2 and the probe-rerun task from 1 to 2, each with an identity migration. `test/fixtures/probe-tools-previous/` holds a store main's code wrote, and `probe-tools-reopen.test.ts` reopens it. [Pull request #734](https://github.com/melian-agent/melian/pull/734)'s branch bumps none of these.

Mutation proof: [the inventory](2026-12-06-issue-725-probe-pinned-tools-mutants.json) is `melian mutants list` over `25fd238d3...ab49f46b5` with `--claims-in` on the 10 files that guard trust or durability. Of its 384 mutants, 369 owe a claim: 285 are killed by an existing test, 60 by a test this pass added or strengthened, and 24 are equivalent, each with its reason. A scratch runner applied each mutant and ran its named test alone, by file and an anchored full name, counting a run only when exactly one test was collected and that test had passed unmutated first. The first pass ran at `ab49f46b5`; reruns ran at this branch's later test commits, through `aeef7e680`, which change no source file. Every run ended with the source restored, which `git status` confirmed.

The new and strengthened tests landed in `d9fb71c82`, `fdf3a5f9a`, `1e95dac8e`, `154500c4e`, `84dd6ccb7` and `aeef7e680`. They cover the CLI's cache environment, `runHeadProbe`'s refusals, tool sorting, digest anchors, the gap sentences, the review's own sandbox and an unopenable cache, `ToolCache.member`'s file, size and read checks at their bounds, the policy file a missing pin names, and the containment step's default tool source.

Open questions:

- The `ProbingDocument` keeps version 3 for its optional `unverified`. An older build would ignore it, but the lens task's bump already stops an older build from running that prober.
- The verification task keeps version 7. It reads the reruns, which carry the environment, and the rerun task's bump stops an older build there.
- The review provisions tools with no GitHub token, while `melian probe` passes its environment's.
- The prober is not told which tools it has; that line waits for #734.
- Adding `probe.tools` to Melian's own `melian.yaml` switches the feature on here, and waits for the maintainer.
