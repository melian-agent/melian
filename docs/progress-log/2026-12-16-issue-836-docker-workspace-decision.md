# Issue #836: the Docker workspace decision

[The Docker workspace decision](../decisions-archive/2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md) lands on `main` before the adapter that [issue #836](https://github.com/melian-agent/melian/issues/836) builds, so the adapter's rounds review against it. It records the maintainer's rulings of 2026-12-16 on [the spike of issue #834](https://github.com/melian-agent/melian/issues/834#issuecomment-7752281185): "docker route" and "802 fallback". It says how a Linux workspace chooses between Docker on gVisor and sandbox-runtime, with no silent fallback for a machine with Docker and no `runsc`, what `runsc` by name proves and how a round proves gVisor, each limit's number given gVisor's own threads, who installs `runsc` in a round, and which of [pull request #802](https://github.com/melian-agent/melian/pull/802)'s follow-ups the route closes and which stay for the fallback. [The design](../design.md) and step 50 of [the plan](../design-implementation-plan.md) gain a paragraph each.

After [an independent review](https://github.com/melian-agent/melian/pull/838#issuecomment-7753685413) and the coordinator's direction, the revision drops the silent fallback, gives the Docker client an empty configuration directory, completes the containment check's rules with a positive control each, requires the real-container tests in CI, keys the adapter into what is reused, and sets out two questions for the maintainer. A run in a cloud session, on Docker 29.9.3 with `runsc` release-20261207.4, confirmed the review's claims about the user's Docker configuration, a `runsc` entry naming `runc`, `--tmpfs`'s `noexec`, Docker's own mounts and memory counting the tmpfs. It contradicted two: `runsc` loads Docker's seccomp profile by default, and the plain `runsc` binary's release path answered 404, so the job installs gVisor's package instead.

After the first reviewed head, 403506ad0, drew Codex's review, [the round](https://github.com/melian-agent/melian/pull/838#issuecomment-7754795136) and [the review of record](https://github.com/melian-agent/melian/pull/838#issuecomment-7754874368), a fix pass, in one commit per finding:

- refuses an image that declares a volume, turns off its entrypoint and health check, and tables every image setting;
- counts a Docker socket as Docker, so a client outside the fixed paths fails closed;
- proves gVisor with a kernel check at each open, in an image of Melian's own, and refuses a `runsc` entry with arguments;
- opens no Docker workspace below an 8 GiB memory reserve, and corrects the runner's count to two;
- keys the adapter by its client and server versions, platform, `runsc` path and release, and the resolved image ID;
- keeps the runner's other daemon settings, its registry mirror included, and pulls Melian's check images;
- proves the round's install steps in a `check.yml` job with no secret, where a `--ref` dispatch could not;
- adds a third question for the maintainer, on running as root, with a run that showed a command as `0:0` leaving a setuid-root file in the copy on the host.

[The round on 103635f4f](https://github.com/melian-agent/melian/pull/838#issuecomment-7755708736) drew six acknowledge findings. A second pass, adding no mechanism by the coordinator's choice of approach:

- keys the workspace by the uid and gid its commands run as, and by the daemon's seccomp profile as `docker info` reports it;
- fixes the container's hostname and resolver with Docker's own flags, checked by a run;
- names concurrent Melian processes off the runner, and the daemon's own seccomp profile, as known limits, with [issue #840](https://github.com/melian-agent/melian/issues/840) for the first;
- holds each open question's stricter option until the maintainer answers, in the decision and in the design.

The maintainer answered the decision's three questions on 2026-12-16, in the coordinator's session, recorded [on the pull request](https://github.com/melian-agent/melian/pull/838#issuecomment-7757246040) and [again](https://github.com/melian-agent/melian/pull/838#issuecomment-7757453014). The keyring gate lifts only where the kernel check in Melian's pinned image has passed. A trusted head, a writer's or one vouched for with `--trust-head`, may fall back to sandbox-runtime where Docker on gVisor is unavailable, and an untrusted head gets Docker on gVisor or nothing; trust is the workspace's `WriterTrust`, and a fallback is recorded and shown. As root, Melian gives the copy to `nobody` and runs every command as `65534:65534`. He read the last round's three findings, which the decision now names as one known limit. One commit folds the answers into the decision, `docs/design.md` and plan step 50.
