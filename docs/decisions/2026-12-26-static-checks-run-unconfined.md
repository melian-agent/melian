# TRUST-8. Static checks run unconfined; one that runs head code needs a trusted head

No static check is sandboxed. Each gets only `PATH`, `HOME`, `TMPDIR` and `LANG`. Biome, tsc and Enola read the head's files. They run for any head, a fork's included.

`static.mutation` runs the head's tests. So it runs in two cases only: under `melian review --trust-head`, the only way for the reviewer to vouch for a head, or for a writer's head ([TRUST-7](2026-12-26-a-head-is-a-writers-only-when-its-exact-pusher.md)) while `trust.writers` is not false. Under the flag, a range whose head is checked out takes the mutation check's settings from the working tree. Without it, they come from the commit the named base is at ([TRUST-1](2026-12-26-the-base-is-trusted-the-host-picks-the-policy-source.md)). A fork's head waits for milestone 3's job that holds no credentials (decided, not built). That job's result is to count as a fork's own CI does. It can fail the review. Its clean answer is evidence for a person to weigh before merging, and never coverage, since the fork's code can forge it.

A configured check that did not run makes the review not reviewed and the status `error`, unless the base's `checks.allowSkip` names it. The one exception is `static.mutation` on a change with no production TypeScript lines. `static.mutation.timeout` defaults to 7,200 s, which is also its most. Other static tools keep 3,600 s.

Why: Twelve rounds on [PR #98](https://github.com/melian-agent/melian/pull/98) and five on [PR #112](https://github.com/melian-agent/melian/pull/112) found the home-built sandbox leaking on every host.

Decided: maintainer, about 2026-10-14, date and place not recorded: "Static analysis tools don't need to run in a sandbox, only agents do."; "fork code run locally -- skipped"

Serves: [promise 13, 17](../promises.md).
