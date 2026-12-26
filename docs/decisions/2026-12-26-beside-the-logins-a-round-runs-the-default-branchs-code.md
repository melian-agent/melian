# TRUST-13. Beside the logins, a round runs the default branch's code and sandboxed probes

The `melian round` workflow runs a review on GitHub Actions. It runs only when started from the default branch. That commit supplies Melian and every helper script that runs while a login is present.

The base and head are review data, with one exception. Once containment is proved, the round runs sandboxed probes of a writer's head in the step that holds the logins ([TRUST-14](2026-12-26-a-round-proves-probe-containment-before-any-login.md)). A probe that escaped through the kernel or the sandbox would reach them. A pull request into another branch is refused, and so is a head no writer pushed. A run on a commit the default branch has left is refused as [PUBLISH-15](2026-12-26-a-rounds-first-attempt-finishes-after-the-default-branch-moves.md) says.

Logins live only in the `melian-round` Environment, a GitHub setting that limits which branch may read a secret. Its deployment branch is `main` alone, and every job that reads a login declares it. "The Environment, not the workflow's own check, keeps the logins from a branch's workflow."

Nothing a static tool printed leaves the job. The artefact is a public copy of the verdict. There is no summary, and no token in `.git/config`.

Why: [PR #275](https://github.com/melian-agent/melian/pull/275) showed four ways to expose the logins: a chosen base, a `--ref` branch, a rerun of old code, and a `biome.json` that extends `/proc/<pid>/environ`.

Decided: maintainer, several rulings during [PR #275](https://github.com/melian-agent/melian/pull/275), about 2026-11-06, dates and places not recorded; probes beside the logins maintainer 2026-11-16 (cs), [issue #505](https://github.com/melian-agent/melian/issues/505)

Serves: [promise 15, 17](../promises.md).
