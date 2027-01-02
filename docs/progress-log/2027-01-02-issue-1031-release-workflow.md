# Melian is published from CI

The second of two pull requests for [issue #1031](https://github.com/melian-agent/melian/issues/1031). Merging it publishes nothing until the maintainer lets npm trust the workflow. The [decision](../decisions/2027-01-02-releases-by-channel.md) says why, and [Releasing Melian](../releasing.md) how.

- `.github/workflows/release.yml` publishes `main` as `next` once a day, and a version of `next` as `latest` when a person asks.
- `scripts/release.mjs` chooses the number, decides whether there is anything to publish, and gives a promoted version its new number.
- `scripts/repack.mjs` holds what packing and a promotion share: pack a folder, then compare each file with what went in. It came out of `scripts/pack.mjs` as it was, but for one fix. A file name in its refusal now has every character outside plain ASCII written out, which a round found on [pull request #1056](https://github.com/melian-agent/melian/pull/1056).

**Rehearsed on a stand-in registry,** with npm's real record of `melian` and npm's own `publish`: a daily release as `0.1.0-next.20270102.1`, the same commit again, which published nothing, and its promotion to `0.1.0`. The two packages differ in the version line alone. What no rehearsal can show is npm's trust in the workflow, and when GitHub starts a daily run.

**Files that guard trust:** `.github/workflows/release.yml`, `scripts/release.mjs`, `scripts/repack.mjs` and `scripts/pack.mjs`. [The inventory](2027-01-02-issue-1031-release-workflow-mutants.json) lists the mutants of the two new scripts. Each of 153 was run by hand against its named test, which failed, and one is equivalent. What is left of `scripts/pack.mjs` has no mutant this change adds. The enumerator does not read a workflow: its tests hold its jobs, rights and order, and run each of its scripts.
