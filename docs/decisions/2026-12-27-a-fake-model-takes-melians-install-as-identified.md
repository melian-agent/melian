# A test's fake model has its process take Melian's install as identified

Amends: [the decision that request keys hold Melian's whole install](2026-11-20-keys-hold-installed-packages.md), for a process that runs our tests

Status: the coordinator's choice, on [issue #948](https://github.com/melian-agent/melian/issues/948), on 27 December 2026. It is not a ruling.

## Problem

A reviewer that runs experiments reported a blocking defect that was not real. It ran a new crash test in Melian's sandbox, the test failed there, and [pull request #946](https://github.com/melian-agent/melian/pull/946) was blocked. The maintainer had to dismiss it.

A probe's `node_modules` links each package back to the checkout. Melian cannot identify an install that links out of itself, so it reuses nothing: a second review starts afresh rather than pick up the first. A test that needs one review to pick up another then fails, whatever the code does. That was 264 tests, in 39 files.

## Decision

`createFakeModels` has its process take Melian's own install as identified. Nothing else does, and only tests call it. The instrumenter's install and a reviewed checkout's are read as before.

- **Every real review is as before.** The walk that reads an install does not change, nor does what leaves one unidentified, and no code Melian ships calls `createFakeModels`.
- **The install still lists what links out of it,** so a warning that names those places still can.
- **Code that ships makes its fakes with `createScriptedModels`,** which assumes nothing. The command's scripted mode stores what it finds, so it could reuse a run made before a linked package changed. An eval can ask a real model beside its fake.
- **What a test stores does not outlive it,** so an assumed install never stands for a later one.

## The switch that was nearly wrong

The first design had the testing module make the switch when it loaded. It rested on a claim that no real review loads that module. The claim was false: `packages/cli/src/models.ts` loads it for the scripted mode, so every real review does. A test for who may use the switch caught it before anything was pushed. The second design made the switch whenever a fake model was made. The first reviews of [pull request #953](https://github.com/melian-agent/melian/pull/953) found that the live evals and the command's scripted mode make one too, and that no test would fail if a real review came to. So the switch is now one that only a test makes.

`packages/pipeline/test/code-version.test.ts` builds an install like a probe's and starts a process on it. One that loads the pipeline's public entry or its testing entry, or that makes the command's own models, scripted or not, refuses the install. One that makes a test's fake model does not. `harness-boundary.test.ts` fails if any other file names the switch, and if any code under a package's `src` or `bin` calls `createFakeModels`.

## What was decided against

- **Skipping such tests where the install is unidentified.** A new crash test is on no list until someone adds it, and that is the case that was reported.
- **Running a failed test on the base as a control.** A test the change adds is not there, so it fails on both, and a real defect would be waved through.
- **Identifying a linked install.** The walk was once wrong about thirteen shapes, and a mistake there reuses a stale review.
- **Copying the install into each probe.** That costs every team about 300 MB and 8 seconds a probe.

## What it gives up

- A test cannot tell, by failing, that its own checkout's install is unidentified. `melian doctor` says so.
- Some tests still fail in a probe for other reasons: those that start a sandbox of their own, those that run the command itself in its scripted mode, and those that need the instrumenter, which Melian refuses through a link. [Issue #952](https://github.com/melian-agent/melian/issues/952) holds them.
