# Model and check tasks run only on the build that created them

Amends: [A producer's code version comes from recorded module hashes](2026-11-18-code-versions-from-recorded-hashes.md), "What follows", which this carries out for the lens, the verifier, the walkthrough and the decider

Amends: [The checks' code version comes from recorded module hashes](2026-11-20-check-code-from-recorded-hashes.md), "What it leaves out", whose gap for a resumed check task this closes

Status: ruled by the maintainer on 2026-11-16, in the coordinator's session, on [issue #437](https://github.com/melian-agent/melian/issues/437#issuecomment-6906681894), that keys hold recorded hashes rather than hand-raised numbers. Ruled by the maintainer on 2026-11-22, in the coordinator's session, on [issue #437](https://github.com/melian-agent/melian/issues/437#issuecomment-7071349041), that a task with no matching build ends aborted and asks no model, an older Melian's task included. Ruled by the maintainer on 2026-11-29, in the coordinator's session, on [pull request #667](https://github.com/melian-agent/melian/pull/667#issuecomment-7250113754), that the resume gap on an install Melian cannot identify is accepted.

## Problem

A lens run, a verification, a walkthrough or a triage decision is reused when its request matches. The request held the run's inputs but not the code that reads the model's answer. Example: a release fixes how `report_finding` reads a finding's lines. A repeat review of a head the old build reviewed matches every request, so Melian copies the old build's findings, read by the old code.

Builds also share a store, so one can resume a task another created. Example: a review under build A starts a lens task, and the process dies mid-lens. Build B opens the store and resumes the task. Without a check, B asks the model and records what it finds under A's key, and A's next review copies findings A's code never read.

## The change

Four producers join `scripts/code-hashes.mjs`, each with the modules TypeScript lists from its entry:

- `lens`, from `review.ts`;
- `verifier`, from `verification.ts`;
- `walkthrough`, from `summarize.ts`;
- `triage`, from the fallback decider, `decisions.ts` and `models.ts`, since the fallback decider asks its model through `models.ts`.

Each request holds its producer's `codeVersion`. The verification, walkthrough and triage requests also hold `packages` and `identified`, as the lens and check requests do since [the installed-packages decision](2026-11-20-keys-hold-installed-packages.md), and attach to nothing on an install Melian cannot identify.

Each task's input records the build that created it: `code`, its producer's code version, and `packages`, the install's digest. `builtBy` in `built-by.ts` writes both, and `builtHere` holds a task as this build's only when both match. An absent field is never this build's. A check task copies its parent checks task's fields, so the checks producer names both.

## A build runs only its own tasks

A task not built here ends aborted, asks no model and records nothing. Its next review creates its own task under its own key, since the stored request, which holds the other build's `code`, no longer matches. Each task already ended this way when a later review replaced it, so an aborted task is one the review knows how to pass over.

Each task refuses once, at the phase that does the work, before any model call or record:

- the lens task in `review`, and the walkthrough in `summarize`, since their `spawn` phases only create child conversations;
- the verifier in `spawn`, before the index's check, so a task the index does not name ends aborted rather than complete empty, and again in `verify`, for a task that spawned under one build and resumed on another;
- the decision task where it already aborts for another decider;
- the check task in `run`;
- the checks task in `start`, which can write a run's records, and in `collect`, which would otherwise record each aborted child as a failed check under the old key.

The open-time scan that unlocks credentials, `resumedProviders`, and `resumesModels` skip a model task not built here, reading only the build fields. A task that will end aborted asks no model, so its route unlocks no provider.

## What it costs

Every task an older Melian left pending ends aborted once, since it records no build. The maintainer accepted that a review interrupted by a crash and then an upgrade runs its lenses again, at a full round's tokens, about $5 here. A stored request without `code` never matches, so each stored head asks its lenses, verifier and decider again once after the upgrade. A walkthrough already stored stands by its revision and route, as [the request-keys decision](2026-11-14-request-keys-as-built.md#reuse-compares-request-keys) says, so only a head without one asks its walkthrough again.

The lens task is version 9, after version 8 on main, from [issue #493](https://github.com/melian-agent/melian/issues/493); the verification task 6, the decision task 3, the walkthrough task 3, the checks task 5 and the check task 6. A build before this change cannot check the build fields, so it refuses these versions. Each migration still runs and keeps the input readable; the task then ends aborted on its build fields. `packages/pipeline/test/build-refusal-reopen.test.ts` reopens a store main's own code wrote, at 68ab22464 with the lens task at version 8, with one task of each kind pending, and shows each end aborted with no model call and no provider unlocked. A repeat review of the head main reviewed there asks the lens again, since main's completed lens run names no code.

## What it leaves out

The code version hashes source alone, so what [the recorded-hashes decision](2026-11-18-code-versions-from-recorded-hashes.md#what-it-gives-up) gives up holds for these producers too.

On an install Melian cannot identify, the install's digest covers only part of the install: a package links out of it, the layout is not npm's, or it passes the directory bound. Two such installs can share a digest, so `builtHere` can hold a task another install created as this build's, and resume it after a crash. Codex's review showed a verifier task doing so after a reopen. The maintainer ruled on 2026-11-29, in the coordinator's session, on [pull request #667](https://github.com/melian-agent/melian/pull/667#issuecomment-7250113754), to accept that gap: "this is melian's own code? we can just use the hash of the melian's code, don't worry about unidentified installs, accept it." The code version each task records is the check. Melian builds no per-process token, refuses no such install, and keeps no in-memory registry for it. A request on such an install still attaches to nothing, as the change above says; only a resume of a live task is exposed.
