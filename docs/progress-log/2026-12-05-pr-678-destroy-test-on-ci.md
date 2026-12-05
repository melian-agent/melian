# [Pull request 678](https://github.com/melian-agent/melian/pull/678): a sound test of the download that stops

CI's rerun on c01e2cd82, run 47476358527, failed one test on Node 22, 24 and 26: "closes the connection of a tarball past its packed bound rather than read the rest", added by da2491137. The source returned `tooLarge`, but the server's reply read `writableFinished`: on the runner, the server finished writing all 512 MiB before the source closed the connection. The macOS check failed only because Linux had not passed that test. The coordinator chose this fix on 2026-12-05; it is not a ruling.

## The change

The test's registry now streams without end and stops only when the connection closes. The test asserts that the connection closes within ten seconds of the fetch returning, and destroys the response in `finally`. No source changed.

The old assertion could not be reproduced failing here: in this container the source's close always reached the server before it finished writing, at 64 MiB and at 512 MiB alike. It measured a race between the writer and the close, and the runner's faster loopback let the writer win. A test that bounds a reader must not let the writer finish; give it a body that never ends and assert the close.

## Proof

- On the head, the test passes in 954 ms, the only test collected.
- With `stream.destroy()` removed from `packages/pipeline/src/npm-source.ts`, in a separate worktree, it fails in 10.9 s on its own wait, `expected false to be true`, not by Vitest's timeout.
