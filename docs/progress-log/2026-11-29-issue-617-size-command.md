# Issue 617, pull request B: a test holds the size step's command

Builder agent: round 3 on [pull request #645](https://github.com/melian-agent/melian/pull/645), at `ae532efc5`, raised the acknowledge finding `a74c6032d154d5ac`. No test checked the size step's command line. The guard test's fake `node` printed its output whatever it was run with, so deleting `--json` still passed. The real command would then print the human line, which the guard refuses, and every comment would say the size could not be read.

The fake `node` now records its arguments and the two state variables, and the test asserts `packages/cli/bin/melian.js records size --json`, with `MELIAN_STATE_DIR` and `XDG_CONFIG_HOME` under `RUNNER_TEMP`. The workflow file is unchanged.

Failing test first: with `--json` deleted from the workflow, the old test passed and the new one failed, on its assertion of what `node` ran. The new test also failed with `records relay`, another bin path, `MELIAN_STATE_DIR` dropped, and `XDG_CONFIG_HOME` dropped. It passes on the unchanged workflow, and the workflow file was restored after each run.

Mutants: the change is a test alone, and the enumerator lists none over it. The five workflow mutants above stand in, each run against this test alone.
