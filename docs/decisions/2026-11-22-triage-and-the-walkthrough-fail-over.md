# Triage and the walkthrough fail over along their route

Amends: [A content filter's refusal fails over to the tier's next model](2026-11-20-content-filter-refusal-fails-over.md), "Triage and the walkthrough take the first model of their route with credentials and fail over on no failure", which no longer holds
Amends: [Quiet review body: lens notes out, caveats once, folded sections](2026-10-25-lens-notes-leave-the-review-body.md), item 3, which gains a third condition
Amends: [A shared record carries no text a tool, a provider or the head wrote](2026-11-16-shared-records-carry-no-outside-text.md), its list of the caveats a record keeps
Amends: [A shared record's classed fields refuse free text when it is read](2026-11-17-shared-record-classes-checked-on-read.md), its list of the caveats a record may hold

Status: the brief of [issue #636](https://github.com/melian-agent/melian/issues/636), which a writer labelled ready. The coordinator's answer of 2026-11-22 on that issue's approach, the key and the stored shape, [recorded on the issue](https://github.com/melian-agent/melian/issues/636#issuecomment-7074451847), is an answer on approach, not a ruling.

## Problem

A lens moves to its route's next model when one fails in a way another provider would not. Triage and the walkthrough asked only the first model of their route with credentials. When that model was at its usage limit, triage answered on no model and every lens ran at its default level, and the published walkthrough was a fixed note. Nothing in the verdict said triage had failed; only each lens's note did.

Example: on 2026-11-21 a host round on [pull request #532](https://github.com/melian-agent/melian/pull/532) ran while its Codex login was at its usage limit. Every lens failed over to its Claude fallback. Triage failed with `openai-codex/gpt-5.6-terra thinking=low failed: Codex error: The usage limit has been reached`, so every lens ran at `careful`, where the same lenses had run at `deep` on the earlier head. The walkthrough failed the same way. The round read as reviewed.

## Decision

Triage and the walkthrough move along their route by the rule a lens follows, `isFailoverError` in `packages/pipeline/src/harness.ts`: a transient failure, a failed login, a usage limit, or a content filter's refusal. Any other failure, and an aborted request, stops there as before.

- Triage's `RouteTextModel` holds every model of the route with credentials, in order, and is named for all of them, joined by `, `. A route of one model keeps the name it had before. The decision records the model that answered as `model`, and each model that refused before it, with its reason cut to 200 characters, as `refused`. A route whose every model refused fails with a reason that names each.
- A review in which triage gave no decision carries the caveat `triage gave no decision, so every lens ran at its default level`: every model refused, or the one that answered gave an answer triage could not use. The terminal verdict prints every caveat as a `Reach:` line, as a publication already did, so a reader sees it without the lens notes. A shared record keeps only the caveats its payload names, and this one is not yet among them, so a shared record says Melian withheld the text. Naming it changes the shared payload, which [issue #649](https://github.com/melian-agent/melian/issues/649) does. The maintainer ruled on 2026-12-04, in the coordinator's session, to amend the decisions that list the caveats. Item 3 of the lens-notes decision gains a third condition: triage gave no decision, so every lens ran at its default level, a condition that held for the whole review and narrowed what every lens could see. The two shared-record decisions keep their lists of `blindCallers` and `lightTriage`, and a record writes this caveat as `withheld` until issue #649 names it.
- The walkthrough's task holds the route's credentialed models after the first as `fallbacks`, and counts the models asked in its checkpoint's `attempt`. Its conversation records the model that answered and the models that refused, by name alone, since the walkthrough is published and a provider's message is not. The host unlocks every provider the route may use, once.

The decision task's key holds the decider's name, so it holds the whole route: a route that drops or adds a model asks triage again, by the coordinator's answer of 2026-12-04 on [issue #636](https://github.com/melian-agent/melian/issues/636). The walkthrough's request key holds the route in order, its credentialed fallbacks included, as [the shared-record decision](2026-11-13-shared-record-behind-a-store-port.md) says a request does, so a review on another route attaches to no live task of this one, by the coordinator's answer of 2026-12-04 on finding b7d040e3e16429e2.

A walkthrough is stored by that key, with the route of the model that answered it as `by`, and the verdict's provenance names the key its review asked. Problem: three rounds in a row found a new way to read a walkthrough's request from the route slot it sat in. Example: a rerun on route `[A, B]` where both models refused exported the walkthrough B wrote on an earlier request under the failed rerun's key, so a shared record said a request answered that answered nothing. Solution: publication posts the walkthrough stored under the provenance's key, and the export shares it only under that key, with `by` as its route, and only when it is what publication posts. A task writes or removes only its own key's entry, so another request's walkthrough is never touched. The coordinator accepted this design on 2026-12-04, as an answer on approach, on [issue #636](https://github.com/melian-agent/melian/issues/636). [The identity guideline](../guidelines/identity.md) row says so.

The verdict document takes version 17. Version 16 belongs to [pull request #536](https://github.com/melian-agent/melian/pull/536), which lands first, by the coordinator's order of 2026-12-04. A version 15 or 16 document's walkthroughs, stored by route, move to `slotWalkthroughs`, one conversion for both, and publish as before for a verdict whose provenance names no key. An older build refuses a version 17 store rather than write a walkthrough by route beside it. A decision's `refused` and a walkthrough task's `fallbacks` and `attempt` take no version: `Decision` copies only the fields it names, and a harness marks every live walkthrough task for abort when it opens, so no checkpoint crosses builds.

## What it gives up

A decision or walkthrough a fallback answered while the head was at its limit is reused once the head is back, while the route still holds the fallback. Asking the head again would cost another light-model call per review for an answer the route already accepts.

The walkthrough's two-attempt limit, from [the settled-attempts decision](2026-10-06-walkthrough-settled-attempts.md), still counts tasks, by the maintainer's ruling of 2026-12-04, in the coordinator's session. With failover each task may ask every model on the route, so the bound is two passes over the route: a route of three that all refuse costs six calls before the limit stops it. [Issue #367](https://github.com/melian-agent/melian/issues/367) takes attempt accounting from there.

A new build asks each revision's walkthrough once: the walkthroughs an older build stored carry no request key, so a review on the new build finds none under its own and asks the light model again. They still publish for the verdicts that older builds decided.

A verdict whose provenance names no key, such as one decided while no light model had credentials, publishes only a walkthrough stored without a key or by route, never one stored under a key.

A triage decision in the host's store keeps each refusal's reason, held to a fixed length, where a lens records only a filter's refusal. Melian prints none of these reasons, and a shared record holds none of them. A walkthrough records no reason at all.

The `melian round` workflow's comment does not print caveats, so it does not show this one; its verdict copy keeps no caveat field. The comment stands outside item 3 of the lens-notes decision until [issue #689](https://github.com/melian-agent/melian/issues/689) prints every caveat there.
