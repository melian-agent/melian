# Read stored evidence without running a review

[Issue #979](https://github.com/melian-agent/melian/issues/979) puts the [shared rule guidance](../../AGENTS.md#briefs) to work for [promises 19, 20 and 24](../promises.md). A host supplies records to the readers and decides where to publish. Reading a round or its coverage should need neither a running review nor GitHub.

[Two rules](../../enola/constraints/readers.yaml) share one list of readers. Enola resolves relative imports to project paths. A TypeScript import can spell a target with `.js`, which does not match the measured `.ts` file. The name rule catches these spellings and both host source prefixes alongside package names. Keeping the host prefixes in that rule alone avoids two findings on the same import. The [first experiment](../spikes/enola-review-readers.md) missed two ways to reach the same code. The pipeline’s index re-exports both `publishReview` and `reviewChangeset`. Tests for `./index.ts` and `@melian-agent/pipeline` failed until the rules covered both. The separate coverage entry point remains available.

These checks see direct imports in three files. They cannot follow an arbitrary re-export or tell whether two callers agree on a verdict. The [planning split](https://github.com/melian-agent/melian/issues/975) offers a next test. Once the planner has its own file, check whether it can import task recovery or publication before adding another constraint.

## What a reviewer sees

The existing `static.enola` check uses the base policy on both trees. This change takes effect on later reviews whose trusted base contains it. It adds no tool invocation to a review.

A new violation gives a **P2** finding on the import line. Melian renders it as a warning. The default resolution asks for acknowledgement. [Shared status](../../packages/cli/src/review-status.ts) counts acknowledgements but can still pass a complete review with no blockers. [Issue #918](https://github.com/melian-agent/melian/issues/918) tracks making acknowledgement hold the merge. The path rule can also give a P3 note at the synthetic location `enola-intent.yaml` when it cannot resolve a target. Even allowed imports such as `@melian-agent/core` and `@melian-agent/pipeline/coverage` can draw this note. It says nothing about whether the import is allowed. The tests check the note separately from the P2 on a forbidden import.

## Reproduce the check

Use the archive for this platform from [tools.yaml](../../tools.yaml). The [integration test](../../packages/pipeline/test/enola-readers.test.ts) supplies its bytes to Melian’s normal digest check. GitHub Actions fetches the pinned tool through the same verifier. Outside Actions the import cases give a skip reason without a local archive. The test that checks the three paths against the real checkout still runs.

```sh
MELIAN_ENOLA_ARCHIVE=/path/to/enola-0.4.40-linux-amd64.tar.gz \
  npx vitest run packages/pipeline/test/enola-readers.test.ts
```

Fifteen forbidden imports each produced the expected rule on line one. The head even removed the policy in the publication case. Five controls passed without a finding on the source line. They cover an unchanged tree, a timing helper, core, the coverage subpath and a caller outside the readers. Removing the path rule from the base lost the finding for `./publish.ts`. Restoring it and removing the name rule lost the finding for `@melian-agent/github`. Both tests failed on the missing finding.

## Signals worth reading

For [the publication change](https://github.com/melian-agent/melian/pull/945), compare `73b3d994d` to `d939ab5d1` with Enola 0.4.40 on packages, manifests, Enola policy and decision documents. Use the same candidate policy on both sides and compare the generated insights with `enola check --detail --format=json`.

- Neither snapshot reported a cycle. That says little about unresolved imports.
- The reported complexity of `publishTask` stayed at 146. It identifies a difficult function but gives no evidence that this change made it worse.
- Three callers reach `RecordedRound.read`, which calls 20 symbols. That makes it a useful place to look for [repeated validation](https://github.com/melian-agent/melian/issues/978). The counts did not change.
- All six exported surface reports were in evaluation fixtures. Neither snapshot repeated the [Markdown hotspot reports](https://github.com/melian-agent/melian/issues/200) on decisions. Keep these signals advisory.

## Check the selectors on live code

In disposable copies of `packages/`, the root manifest and `enola/`, install the candidate rules, run `enola --generate .`, then `enola constraints lint .` and `enola constraints ledger --json .`. With 0.4.40, both rules reported zero breaches and zero exemptions on each snapshot. Counts refer to matched facts. The target column counts the three pipeline files. The name rule checks host prefixes separately.

| Snapshot | Reader dependencies | Target facts |
| --- | ---: | ---: |
| Main at `de9538c09` | 15 | 329 |
| [Publication](https://github.com/melian-agent/melian/pull/945) at `b4195c312` | 15 | 331 |
| [Pull request #984](https://github.com/melian-agent/melian/pull/984) at `231b70d28` | 15 | 331 |
| [Pull request #985](https://github.com/melian-agent/melian/pull/985) at `c01906c21` | 15 | 330 |

## Why check direct imports

On main, importing `verification.ts` or `pull-request-rounds.ts` from a reader passed even though both can lead to a writer. Enola 0.4.40 skipped `forbid_reach` because the component exceeded its traversal limit. A trial with `allow` and `only` caught the import of `verification.ts`, but would also reject the harmless `task-timing.ts` control.

The three readers import `@melian-agent/core` and [14 local modules](https://github.com/melian-agent/melian/pull/986#issuecomment-8262327646) across all four snapshots. The local set grew from 11 at `216c30b51` to 13 at `cb4fc20dd` and 14 at `0849b1e40`. Listing every permitted helper would turn ordinary reader changes into policy changes.
