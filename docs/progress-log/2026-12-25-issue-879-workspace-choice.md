# Issue 879: `melian doctor` says which workspace adapter each kind of head gets

[Issue #879](https://github.com/melian-agent/melian/issues/879), with [issue #816](https://github.com/melian-agent/melian/issues/816).

A Linux workspace can run its commands in Docker on gVisor or under sandbox-runtime. Nothing chose between them, and `melian doctor` knew only sandbox-runtime. `LinuxAdapters` in `packages/pipeline/src/workspace-choice.ts` now holds the maintainer's rule. Docker opens for every head. Where Docker refuses, sandbox-runtime opens for a trusted head alone. Doctor prints the answer for both kinds of head, with Docker's cause, and `--workspace` asks about one adapter alone. Where sandbox-runtime would open, doctor warns that commands run the machine's programs and not `workspace.image`.

[The decision](../decisions/2026-12-25-doctor-alone-chooses-a-workspace-adapter-yet.md) leaves `melian review`'s options and the fallback's record to [issue #780](https://github.com/melian-agent/melian/issues/780), since no review opens a workspace yet.

`Workspace.open`'s check of whether the host trusts the head is now `headRefusal`, which the choice also calls, so the two cannot come to differ. Its messages are unchanged.

## Tests

The tests came first and failed for want of the module and the option. The choice is tested with Docker alone, sandbox-runtime alone, both and neither, for a vouched, a pushed, a distrusted writer's and an untrusted head. Doctor has a test for each of the adapter's 18 causes, from a table the compiler requires to name every one.

Doctor ran against real Docker 29.9.3 with runsc release-20261214.0 in a cloud session:

- As root, with the image present, both kinds of head open under Docker, in 3.6 seconds for the whole of doctor.
- As root, with the image missing, none opens: Docker names the image to pull, and sandbox-runtime refuses root.
- As `nobody`, who may not reach the daemon's socket, a trusted head falls back to sandbox-runtime and an untrusted one opens none.

The real suite, `docker-workspace-real.test.ts`, passed 11 of 11 in the same session.

## Mutants

Two files guard trust: `packages/pipeline/src/workspace-choice.ts` and `packages/pipeline/src/workspace.ts`. `melian mutants list origin/main...HEAD` lists 51 generated mutants in them, and [the inventory](2026-12-25-issue-879-workspace-choice-mutants.json) records each claim. Each ran against its named test alone, after that test passed unmutated, and all 51 were killed. Three survived the first run. They left a key present with the value `undefined`, which `toEqual` does not see, so the tests now use `toStrictEqual`.
