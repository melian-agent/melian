# Learnings keep one line each in AGENTS.md

Choice: `AGENTS.md` lists each learning's symptom, one line each, and the rules that must be known beforehand. The whole text of each is in [docs/learnings.md](../learnings.md), under the same number.

Status: the maintainer's ruling of 2026-12-28 (his time), in the coordinator's session: "Shorten the lessons". The form is the coordinator's.

## Problem

`AGENTS.md` had grown to 179 KB, and 98 KB of that was 168 learnings. Every agent's session loads the file, and sends it again with every call. The conventions lens is given it too, before it sees any code. [Issue #957](https://github.com/melian-agent/melian/issues/957) found that this lens opens with about 198,000 tokens of our own rules, and ran out of tokens on a large change.

A learning is needed when its symptom appears, and seldom before.

## What stays in sight

- **Every symptom.** An agent that meets one finds its line in what it already holds, and reads one entry. The line is the entry's first sentence, unchanged.
- **The rules that come too late once broken,** such as never signalling a process group, or never running `git rebase --exec` with the gate.

The entries moved whole. Only their links, and words such as "above" that pointed at a place in the old file, changed. `scripts/learnings.test.mjs` fails when an entry has no line, or a line no entry.

## What it gives up

An agent that does not look its symptom up misses the cause and the fix. Before, the text was in front of it, among 167 others.
