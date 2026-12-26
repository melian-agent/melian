# STORAGE-2. A finding's ID is file, rule, normalised snippet and occurrence ordinal

A finding's ID hashes "file, rule, normalised snippet, and occurrence ordinal". The ordinal tells two equal snippets in a file apart. Line numbers stay out, with one exception. A finding with no snippet uses something else in its place:

- a Biome or tsc result whose lines cannot be read uses its line and column;
- another tool's result uses a hash of its message.

An Enola result's snippet is its first line alone.

A sighting never changes once written, for one head, lens and ID. Adjudication merges sightings by a fixed rule, never by which was written first.

Why: Two equal snippets must not collide, and a line that shifts must not change the ID.

Decided: base rule not recorded; Enola's one line maintainer 2026-11-13, a builder's session, [issue #346](https://github.com/melian-agent/melian/issues/346); the other exceptions come from static-area decisions

Serves: [promise 4](../promises.md).
