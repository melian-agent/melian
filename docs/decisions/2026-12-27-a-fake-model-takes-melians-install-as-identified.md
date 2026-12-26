# A process that makes a fake model takes Melian's install as identified

Amends: [the decision that request keys hold Melian's whole install](2026-11-20-keys-hold-installed-packages.md), for a process that makes a fake model

Status: the coordinator's choice, on [issue #948](https://github.com/melian-agent/melian/issues/948), on 27 December 2026. It is not a ruling.

## Problem

A reviewer that runs experiments reported a blocking defect that was not real. It ran a new crash test in Melian's sandbox, the test failed there, and [pull request #946](https://github.com/melian-agent/melian/pull/946) was blocked. The maintainer had to dismiss it.

A probe's `node_modules` links each package back to the checkout. Melian cannot identify an install that links out of itself, so it reuses nothing: a second review starts afresh rather than pick up the first. A test that needs one review to pick up another then fails, whatever the code does. That was 264 tests, in 39 files.

## Decision

`createFakeModels` has its process take Melian's own install as identified. Nothing else does.

- **Every real review is as before.** The walk that reads an install does not change, nor does what leaves one unidentified, and a real review never makes a fake model.
- **The install still lists what links out of it,** so a warning that names those places still can.
- **The command's scripted mode makes a fake model,** under `MELIAN_TEST_SCRIPT`. What it stores holds that its install was identified, and a real review on that install holds that it was not, so neither reuses the other's.

## The switch that was nearly wrong

The first design had the testing module make the switch when it loaded. It rested on a claim that no real review loads that module. The claim was false: `packages/cli/src/models.ts` loads it for the scripted mode, so every real review does. A test for who may use the switch caught it before anything was pushed. So the switch is an act a real review never takes, not a module it might load.

`packages/pipeline/test/code-version.test.ts` builds an install like a probe's and starts a process on it. One that loads the pipeline's public entry, its testing entry, or the command's own models module refuses the install. One that makes a fake model does not. `harness-boundary.test.ts` fails if any other file names the switch.

## What was decided against

- **Skipping such tests where the install is unidentified.** A new crash test is on no list until someone adds it, and that is the case that was reported.
- **Running a failed test on the base as a control.** A test the change adds is not there, so it fails on both, and a real defect would be waved through.
- **Identifying a linked install.** The walk was once wrong about thirteen shapes, and a mistake there reuses a stale review.
- **Copying the install into each probe.** That costs every team about 300 MB and 8 seconds a probe.

## What it gives up

- A test cannot tell, by failing, that its own checkout's install is unidentified. `melian doctor` says so.
- Some tests still fail in a probe for other reasons: those that start a sandbox of their own, and those that need the instrumenter, which Melian refuses through a link. [Issue #952](https://github.com/melian-agent/melian/issues/952) holds them.
