# A model its provider no longer serves fails over to the next

Amends: [A provider's usage limit fails over to the tier's next model](2026-10-16-failover-on-provider-limit.md), "Any other failure, such as a malformed request, still fails without trying another model", which no longer covers a model the provider stopped serving

Status: the coordinator asked for it on 31 December 2026, for [issue #990](https://github.com/melian-agent/melian/issues/990). It is no ruling of the maintainer's. It serves promise 12 of [what Melian promises](../promises.md).

## Problem

On 31 December 2026 OpenAI stopped serving `gpt-5.6-sol` and `gpt-5.6-terra` to a Codex login on a ChatGPT plan. It answers: "The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account."

Melian did not know that answer as a reason to try the next model, so it failed the lens. In this repository the design lens and the prober are routed to those two models. So a round with a working login would have read not reviewed every time, though each route names a Claude model to fall back on.

## Choice

`isFailoverError` in `packages/pipeline/src/harness.ts` counts that answer as a reason to move on. A lens, its planner and prober, the verifier, triage and the walkthrough all ask that one function.

It matches the whole message in three forms. Two are what OpenAI sent on 31 December 2026, asked over each of pi-ai's transports: bare, and after the `Codex error: ` that pi-ai puts before one that comes in the stream. The third is the JSON body `{"detail":"…"}`, which [people reported from Codex in November 2025](https://github.com/openai/codex/issues/6603) and pi-ai does not open. A malformed request that quotes the message, or another setting that is "not supported", does not match and still fails.

The lens's record names the model that answered. Nothing says that another was wanted, since a fallback the route accepts is no departure from it. A usage limit is as silent, but it passes, and a withdrawal does not.

## What it gives up

- **A misspelt model on a Codex route no longer fails the lens** when the route has another, and no line of the review says so.
- **Only this one provider's wording is matched.** It is the one seen. Another provider's answer for a model it withdrew still fails the lens, until someone sees it and adds it.
