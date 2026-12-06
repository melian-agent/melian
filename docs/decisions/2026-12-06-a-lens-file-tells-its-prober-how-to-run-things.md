# A lens file tells its prober how to run things

Amends: [A trust-boundary level that runs probes](2026-11-07-trust-boundary-level-that-probes.md), the prober receives the plan alone: it also receives the lens files' section for the prober
Amends: [Each lens that probes plans, probes and is judged in wording of its own](2026-11-16-probing-wording-per-lens.md), every other line the prober reads is shared: the section for the prober is the repository's

Status: chosen by the builder for [issue #728](https://github.com/melian-agent/melian/issues/728). The maintainer ruled on 2026-12-06, in the coordinator's session, that the prober reads the lens file's own text. The marked section is the coordinator's refinement of that ruling, a choice of approach, not a ruling of its own.

## Problem

Melian's prober wording names no test runner, since two rounds on [pull request #724](https://github.com/melian-agent/melian/pull/724) found a Vitest recipe untrue for some repository or lens. That left a repository no way to tell its prober how it runs things. This repository's probers kept failing on their own first draft of a script: a check written under TMPDIR that imported a workspace package by name, or a Vitest run that wrote into the read-only `node_modules`.

## Choice

The prober reads the text under one heading, `## For the prober`, from each file in the lens's `extends` chain, the built-in first. The heading is compared exactly: depth two, that text alone, in that case. Melian finds it with `mdast-util-from-markdown`, so a heading inside a code fence is text and is ignored. A file with the heading twice is refused when it loads. The section runs to the next heading of depth two or above.

The prober reads the section on the same footing as the planner reads the lens body, unquoted, as policy, and from the same revision. A pull request's review reads both at the base, so a head's edit to a lens file reaches neither role in that head's own review. A range the reviewer has checked out reads both from the reviewer's own worktree, so the reviewer's edits count, as they always have for the body. The section is never read at a different revision from the body, and Melian's heading over it names no revision. The section sits after Melian's own wording and before the lens's policy, under a heading of Melian's.

The section is text the repository's writers committed, on the same footing as the lens body, so a section that narrows probing, such as one that tells the prober to skip an attack, is the repository's policy, as a body that narrows reading is. What makes that true is that a change to a lens file draws a policy notice a maintainer must read before it merges. Melian sets no fence on what the section may say.

Built-in lenses carry no section, so today only a repository's text reaches the prober.

The prober gets the section and not the whole body, for three reasons:

- The body is about 10 KB of reading instructions, written for a reviewer who reads the change. They cut against the prober's role, which is to run each attack in the plan it receives.
- The body defines the severity levels, which the prober already reads in the lens's policy. Giving it both would define them twice.
- A key should hold only what its reader is shown. The section joins the prober's instructions, which key the probing run, so only a change to what the prober reads asks it again.

The section also stays in the body, so the planner and every reading run of the lens see it. The planner plans attacks the prober must be able to run, so it is better for knowing how the repository runs things. A reading run that cannot run anything reads a few lines it does not need, and taking the section out of the body would change every reading lens's instructions for that.

A front-matter key was considered and not taken: the maintainer chose the lens file's own text over a new field.

## Consequences

The tests lens file now holds the Vitest command that core's tests wording held, with `--configLoader runner`, which this repository's pinned Vite supports. The trust-boundary-probes lens file holds a worked script that runs in the sandbox as written; a real-sandbox test runs both. Every probing run is asked again once, since the shared wording gained the section's heading, and both lens files' versions move.
