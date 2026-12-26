# FINDING-3. An unresolved acknowledgement fails `melian/review`

`melian/review` is the status on a commit that lets it merge. When `melian publish` posts it:

- an incomplete review gives `error`;
- otherwise, any block or unresolved acknowledgement gives `failure`, described `N finding(s), B blocking, A unresolved acknowledgement(s)`.

This holds for every round `melian publish` posts, an owed-only round included ([STORAGE-32](2026-12-26-an-owed-only-round-acts-on-the-answer-it-rebuilt.md)). Only `melian dismiss "#N"` and then a publish clears it. Reading or replying on GitHub does not.

**Policy notices.** They get no exemption from `melian publish`. There is one other way to answer one: a recorded read, when the coordinator sets the status under the one-full-review rule ([PROCESS-21](2026-12-26-three-reviews-on-one-first-head-a-review-of-each-fix.md)). Only the maintainer's own read, with the lines quoted, answers a notice that blocks. The one exception is a notice on `scripts/macos-tests.json`, which the coordinator may read. [PROCESS-20](2026-12-26-what-the-coordinator-may-do-for-the-maintainer.md) says which notices at `acknowledge` the coordinator may read.

**Where one does not fail today.** An acknowledge finding does not fail the status an Actions round sets ([PUBLISH-13](2026-12-26-an-actions-round-sets-melian-review-and-the-builder-queues.md)). Nor does it fail the verdict of an owed-only round, though it fails the status `melian publish` posts for one.

**One rule everywhere (decided, not built, [issue #918](https://github.com/melian-agent/melian/issues/918)).** By default, an unanswered acknowledge finding is to fail the status on GitHub as on a host. The `melian.yaml` of the branch the change merges into can change that. The change under review never can. The one function that decides the status reads the setting. It waits for [issue #889](https://github.com/melian-agent/melian/issues/889), so that answering a finding takes one command first.

**Exit codes.** 0 passed, 1 blocking, 2 not reviewed, 3 findings without blocks.

Why: [PR #117](https://github.com/melian-agent/melian/pull/117) merged policy notices under a green required status.

Decided: maintainer 2026-12-26 (cs), for one rule everywhere: "default should be the acknowledge holds, but should be overridable by main's melian.yaml settings". It ends his Actions exception of 2026-11-07 once built. The host rule coordinator ([PR #142](https://github.com/melian-agent/melian/pull/142)). That a recorded read answers a blocking policy notice is in the merge rule the maintainer approved on 2026-12-24, in [pull request #899](https://github.com/melian-agent/melian/pull/899). That only his own read does, but for the macOS test list, maintainer 2026-12-26 (cs): "all as recommended", to a list that held "927 blocking is mine". That the host rule covers a published owed-only round coordinator 2026-12-26, not a ruling

Serves: [promise 13, 14](../promises.md).
