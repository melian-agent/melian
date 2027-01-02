# The design lens and Codex's review move to GPT-6.1 Sol

Amends: [The design lens runs on Codex's model and effort](2026-10-24-design-lens-on-codex-route.md), the model both run on
Amends: [A lens names its own model route](2026-11-08-lens-routes.md), rule 10, the model in the design lens's route

Status: the maintainer answered "All as recommended" on 1 January 2027 (his time), in the coordinator's session, to a list that held "Design to Sol now". [Issue #990](https://github.com/melian-agent/melian/issues/990) records it. It serves promises 10 and 12 of [what Melian promises](../promises.md).

## Problem

OpenAI stopped serving `gpt-5.6-sol` to a Codex login on a ChatGPT plan on 31 December 2026. The design lens was routed to it, and Codex's adversarial review ran on it. So the review was refused. The lens failed, until [a withdrawn model came to move a lens on](2026-12-31-a-withdrawn-model-fails-over.md), and from then it always ran on Claude Opus.

## Choice

Both move to `gpt-6.1-sol` at high effort. They stay on one model, so that the two can be compared and the lens can one day replace the review. The lens still falls back to Claude Opus.

`light`, `medium` and the verifier's list keep naming `gpt-5.6-terra`, which is gone too. A lens that meets it moves on to Sonnet, by [the decision on a withdrawn model](2026-12-31-a-withdrawn-model-fails-over.md). Each file's policy digest holds the `accept` list of every tier, so to change one would throw away every reviewer's finished reads on each open pull request. They change once, after the trial that follows the Pi upgrade.

## What it gives up

- **The design lens's own finished reads** on a pull request, once it takes this in. The other lenses keep theirs, since a lens's own route is in its digest alone.
- **A comparison in one piece.** Codex's reviews before this day ran on another model.
- **Heavy and design now run one model.** The design lens no longer brings a second opinion from another model of OpenAI's.
