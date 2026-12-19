# A sighting belongs to one lens variant

Amends: [the reader's rules](2026-12-12-coverage-reader-rules.md), its rule that a lens owes a finding's file by its own sightings

Status: the coordinator chose this rule, option D on [issue #828](https://github.com/melian-agent/melian/issues/828), on 2026-12-15. It is not a ruling. Whether a fixed finding keeps its file owed at every later head is still the maintainer's question.

## Problem

Two lens folders can share a name and differ in scope, so one name has several variants, each with its own version and policy digest. The reader's rules say a lens owes a finding's file while none of its own sightings of that finding stands. Before [pull request #837](https://github.com/melian-agent/melian/pull/837), "own" meant the same name. One variant's standing sighting then hid another variant's fallen one, and a read by one variant covered the other.

For example, `correctness` runs on `a/` and on `b/`. Both sight one finding on `b/x.ts`, which cites `b/y.ts`. Then `b/y.ts` changes, and only the `a/` variant's sighting still stands. The `b/` variant owed nothing, because a sighting of its name stood.

## Rule

A lens's own sightings and reads are those of its name and version. A record belongs to the variant present at the head whose version it names. If none does, it belongs to the variant whose digest at that file the record was shown the file under. If neither matches, it belongs to every variant of its name.

So an edited lens's earlier record counts for that variant by its digest. A fallen sighting from a variant no longer present makes every variant of its name owe the file. Reads still cover by each file's digest, as before.

## Why

Version first, because a version names one variant exactly, and a digest can be shared. The digest second keeps an edited lens's earlier records counting for it. Every variant last fails closed: when the reader cannot tell whose a sighting is, it re-reads rather than skips.
