# [Pull request 678](https://github.com/melian-agent/melian/pull/678): the close test stops itself

On 11226b1c0, run 47586059738's `check (24)` and `check (26)` jobs sat in `npm run check` for more than 90 minutes, while `check (22)` passed. GitHub serves no log until a job ends, so the cause is not known. The test that 11226b1c0 rewrote was the likeliest: its registry streamed without end, so if the source never closed the connection and `fetch` never returned, nothing ended the stream, and `afterEach` waited on that connection for good. The coordinator chose this change on 2026-12-06; it is not a ruling. The source is unchanged.

## How the source closes

Read from `node_modules` and probed on Node 22.23.4 with an endless local server. `collect` destroys make-fetch-happen's caching pipeline, which destroys minipass-fetch's body, a plain `Minipass` fed from the socket's `data` events. That does not close the socket. The next chunk's write to the destroyed `Minipass` emits `ERR_STREAM_DESTROYED`, and minipass-fetch's error listener calls `req.abort()`. In both probes the server counted about 90 MB written before its close, against 1 MB read by the client: that count is socket buffering. So the first form of the test, which asserted the server had not finished writing 512 MiB, measured the runner's buffers, not the source.

## The change

- The registry's endless writer destroys its own response after 20 seconds and records that it did. The test asserts the connection closed before that, so a source that never closes fails at 20 seconds, and the stream always ends. The test's timeout is 40 seconds.
- `afterEach` calls `closeAllConnections()` before `close`, so a connection a test left open cannot hold the file's teardown.

## Proof

- On the head, the test passes in 1.0 s, the only test collected, and the whole file passes.
- With `stream.destroy()` removed from `collect`, in a separate worktree, it fails in 20.1 s, `expected false to be true`, on the server's own stop rather than Vitest's timeout.

If CI's Node 24 or 26 fails this assertion, the source closes no connection there, and a fix to the source comes to the coordinator first.
