# A lens document whose "files read" record main wrote

`document.json` was recorded at main `313236461`, before any production code changed for [issue #750](https://github.com/melian-agent/melian/issues/750).

The recorder called main's `readDiff.execute` once, naming `src/caf%E9.ts` and `src/b.ts`, over a stand-in `ToolExecutionApi` that keeps one `melian.lens` document in memory. Its revision holds three files: two stored under `src/caf%E9.ts` (core's form of a non-UTF-8 `caf\xe9.ts`, and a literal `caf%E9.ts`) and `src/b.ts`. Main reached the first of the two and wrote its `diffRead` entry by path alone. The recorder wrote the document as main's commit left it, and nothing in it was written by hand.

The test reads that document with the current `DiffReads` and finds no file read: an entry with no file number counts as not read.
