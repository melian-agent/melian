# Melian runs on Pi 1.12, and a person copies the store first

Amends: [lens budgets](2026-10-04-lens-budgets.md), how a spent budget ends the conversation

The maintainer answered on 1 January 2027 (his time), in the coordinator's session: "Upgrade Pi, then try Astra", for [issue #991](https://github.com/melian-agent/melian/issues/991), and "Back up by hand", for [pull request #999](https://github.com/melian-agent/melian/pull/999#issuecomment-8268884282). The rest is the builders'. It serves [promises 10 and 11](../promises.md).

## Problem

Pi 1.1.0 does not know GPT-6.3 Astra, GPT-6.2 or GPT-6.1 Terra, so no route can name them. Version 1.12.0 does, and it changes these things Melian relies on.

- **The store's format.** Pi rewrites a SQLite store when it first opens it, and 1.1.0 cannot read the result. Example: one run of the new build in any worktree of a clone upgrades the store that every other worktree's build reads.
- **What ends a run.** In 1.1.0 a tool that handed off ended the run. In 1.12.0 a handoff starts another generation. A walkthrough and a lens with a spent budget would each be asked again.
- **What an interrupted request costs.** When the host dies while a model answers, 1.12.0 counts that as one failed attempt.

## Choice

**A person copies the store before the new build first opens it.** Melian makes no copy and says so. [The CLI guideline](../guidelines/cli.md) gives the steps, and how to go back.

**When any tool asks for the end, the conversation ends, whatever else was in that turn.** Pi ends a run only when every call of the round asks, and a call it refuses itself asks for nothing. So Melian reads what each call asked once the round has settled, and adds a task that ends the run when one did. Without it, a valid walkthrough beside a malformed call cost a second request, and was lost if that request failed.

The walkthrough asks as soon as it is recorded. A lens, a planner, a prober and a verifier ask when their budget is spent. None of them asks at its first record: a planner may replace its plan and then report findings, a verifier may state a severity in a second report, and a prober answers many attacks.

**A provider's limit is what pi-ai says it is.** pi-ai 1.12 will not retry more kinds of limit, such as a Z.AI plan limit, and exports no list of them. Melian kept a copy of the list, so a lens on such a limit failed where it used to move to its fallback. It now asks pi-ai whether it would retry the error with a 429 in front, which it does for every error but a limit.

**A name a model gave a property stays out of an error.** The new validator prints it. A name that is not a plain word of at most 64 characters is replaced.

**An interrupted request uses an attempt.** Melian's retry policy is unchanged. With retries on, the lens is asked again. With retries off, it reports the interruption.

**Melian's documents keep the history they kept.** Pi 1.12.0 asks each document when to store a whole copy. Melian answers never, which is what 1.1.0 did unasked.

## Why not an automatic copy

It would double the disk a store takes, need a rule for when to delete the copies, and put review findings in a second place. One copy by hand, once, is less to go wrong.

## What this gives up

- **Going back loses what was written since the copy.** It stays in the upgraded store, which the old build cannot read.
- **Someone who skips the step finds out only when they try to go back.**
- **Codex receives a brief in another place.** It moves from the request's instructions to the first message. The words are the same. The pull request holds the measurement of what that changes.
