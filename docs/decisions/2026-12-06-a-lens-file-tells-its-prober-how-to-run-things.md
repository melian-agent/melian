# A lens file tells its prober how to run things

Amends: [A trust-boundary level that runs probes](2026-11-07-trust-boundary-level-that-probes.md), the prober receives the plan alone: it also receives the lens files' `prober` text
Amends: [Each lens that probes plans, probes and is judged in wording of its own](2026-11-16-probing-wording-per-lens.md), every other line the prober reads is shared: the lens files' `prober` text is the repository's

Status: chosen by the builder for [issue #728](https://github.com/melian-agent/melian/issues/728). The maintainer ruled on 2026-12-06, in the coordinator's session, that the prober reads the lens file's own text. The front-matter key is the coordinator's refinement of that ruling, a choice of approach, not a ruling of its own; it replaced a Markdown heading after two rounds, as Dropped choices says.

## Problem

Melian's prober wording names no test runner, since two rounds on [pull request #724](https://github.com/melian-agent/melian/pull/724) found a Vitest recipe untrue for some repository or lens. That left a repository no way to tell its prober how it runs things. This repository's probers kept failing on their own first draft of a script: a check written under TMPDIR that imported a workspace package by name, or a Vitest run that wrote into the read-only `node_modules`.

## Choice

A lens file's front matter gains one optional key, `prober`, whose value is the text for the prober, usually a block scalar. It is validated as the other front-matter values are: text, and at most 8 KiB in UTF-8, counted on the key's own value so the prober's instructions cannot grow to the size of the whole file. White space alone counts as no text. The prober reads the key from each file in the lens's `extends` chain, the built-in first, joined by a blank line.

The prober reads the text on the same footing as the planner reads the lens body, unquoted, as policy, and from the same revision. A pull request's review reads both at the base, so a head's edit to a lens file reaches neither role in that head's own review. A range the reviewer has checked out reads both from the reviewer's own worktree, so the reviewer's edits count, as they always have for the body. The text is never read at a different revision from the body, and Melian's heading over it names no revision. It sits after Melian's own wording and before the lens's policy, under a heading of Melian's.

The text is what the repository's writers committed, on the same footing as the lens body, so text that narrows probing, such as text that tells the prober to skip an attack, is the repository's policy, as a body that narrows reading is. What makes that true is that a change to a lens file draws a policy notice a maintainer must read before it merges. Melian sets no fence on what the text may say.

Built-in lenses carry no `prober` text, so today only a repository's text reaches the prober.

The prober gets the key's text and not the whole body, for three reasons:

- The body is about 10 KB of reading instructions, written for a reviewer who reads the change. They cut against the prober's role, which is to run each attack in the plan it receives.
- The body defines the severity levels, which the prober already reads in the lens's policy. Giving it both would define them twice.
- A key should hold only what its reader is shown. The text joins the prober's instructions, which key the probing run, so only a change to what the prober reads asks it again.

The planner and the lens's reading runs do not get the text, since it is not in the body. The planner loses little: it plans what to attack and what a passing and a failing probe would print, and the prober, which writes and runs each probe, is the role that needs the recipe. A planner that once could have shaped an attack to the repository's runner now leaves that to the prober. A lens whose writers want the planner to know too can say it in the body as well.

The YAML parse that reads the key is the one every lens file already gets, so the key adds no new parse. Its worst cases at the file's size bound, runs of tags or anchors, take about 1.4 seconds at 64 KiB and are already on `main`; [issue #735](https://github.com/melian-agent/melian/issues/735) tracks them.

## Dropped choices

The whole body. The prober would have read the body as the planner does. It was dropped for the three reasons above.

A Markdown heading, `## For the prober`, in the body. Two rounds on [pull request #734](https://github.com/melian-agent/melian/pull/734) and the measurements that followed showed its cost. Finding a heading exactly, and not one inside a code fence, needed a Markdown parser, and `mdast-util-from-markdown` became a dependency of core, which drew two blocking policy notices, on `packages/core/package.json` and the lockfile. Every review parses the head's lens files, and the parse ran superlinear on crafted bodies at the size bound: 13 to 37 seconds for `*_` repeated, 3.3 seconds for `> `, and, with emphasis and block quotes turned off, 140 seconds for `+ ` and 68 seconds for `1. `. Each fix found another construct. By the convergence rule, the class went back as a design question, and the coordinator chose the key, which needs no parse Melian did not already run.

## Consequences

The tests lens file now holds the Vitest command that core's tests wording held, with `--configLoader runner`, which this repository's pinned Vite supports. The trust-boundary-probes lens file holds a worked script that runs in the sandbox as written; a real-sandbox test runs both. Every probing run is asked again once, since the shared wording gained the heading over the repository's text, and both lens files' versions move.

Front matter is strict, so a build from before this change refuses a lens file that has the key. That fails closed: the lens does not load, so no review runs without the recipe. A repository adds the key only once the build that reviews it knows it.
