# STORAGE-12. Triage question records keep their reachable history, and repository tests read one commit

`questions.json` records each version of the questions triage asks, so its measurements can be compared. Each version is compared with every earlier record that git can reach from `HEAD`. "A version may be added, never changed or deleted." `recordHistory` refuses history that is unreadable, empty or shallow, for every caller.

There is one exception. Outside CI, on a shallow clone, the test on the real checkout checks the present fingerprint, then skips the rest and prints how to fetch the history. Under `CI` it fails.

**Tests of the whole repository** resolve `HEAD` once, and load decision paths, titles and the rendered index from that commit. No test needs a remote ref in the real checkout. A test of refs or branches builds its own repository.

Why: Comparing with `HEAD` alone let one commit rewrite a record and its baseline together. Cloud sessions clone shallow ([issue #325](https://github.com/melian-agent/melian/issues/325)). A scratch repository had no remote refs, so a test of `origin/main` failed there ([pull request #98](https://github.com/melian-agent/melian/pull/98)).

Decided: not recorded ([PR #98](https://github.com/melian-agent/melian/pull/98)); the shallow exception maintainer 2026-11-08 (cs), [PR #329](https://github.com/melian-agent/melian/pull/329)

Serves: [promise 18](../promises.md).
