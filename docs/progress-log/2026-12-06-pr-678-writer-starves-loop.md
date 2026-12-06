# [Pull request 678](https://github.com/melian-agent/melian/pull/678): the close test's writer yields to the loop

The close test hung `check (24)` and `check (26)` on 11226b1c0, and `check (24)` on b88044fdb. After the maintainer cancelled the runs, the coordinator read their logs: each job listed every test file but `packages/pipeline/test/npm-source.test.ts`. The coordinator proposed the cause on 2026-12-06; this pass proved it. It is not a ruling.

## Cause

The test's endless writer wrote again straight from each write's callback. Once the client closed the connection, every write failed and called back before the response read as destroyed, so the writer looped without letting the event loop turn. No timer fired: not the server's own 20-second stop, not the test's 40-second timeout, not Vitest's.

## Reproduction

- A scratch script ran the writer against a client that destroys its connection once it has read 1 MB, with a 3-second timer in the process. A parent stopped any child still alive after 30 s, by its recorded pid.
- On Node 24.22.1, over plain http, the old writer spun at 100% CPU in three of three runs, and its timer never fired. On Node 22.23.4 it ended in three of three runs, as `check (22)` did on CI. Over TLS it ended on both versions in each of the eight runs tried, with four ways for the client to close.
- The committed test, unfixed, on Node 24.22.1, run alone ten times under a 120-second bound held outside the process: six runs never reported and were stopped by recorded pid, each with its Vitest worker at about 97% CPU; four passed in 5 to 7 s.

## The change

The writer stops on the write callback's error and yields with `setImmediate` before the next write. The other writers in the file are bounded already: the 997-byte writer stops at its archive's end, and the trickle writes from `setInterval`, which lets the loop turn between writes.

## Proof

- The scratch script's fixed writer ended in five of five runs on Node 24, and in three of three on Node 22.
- The fixed test file passed on Node 24 in three of three runs, 140 tests each, and on Node 22.
- The fixed test, alone, on Node 24 under the same bound: ten of ten passed, in 5 to 6 s.
- With `stream.destroy()` removed from `collect`, the fixed test fails at 20.2 s, `expected false to be true`, in two runs on Node 24 and one on Node 22: the server's own stop now fires, so a source that never closes fails rather than hangs.
