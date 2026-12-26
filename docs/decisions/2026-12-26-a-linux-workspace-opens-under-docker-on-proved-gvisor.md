# TRUST-24. A Linux workspace opens under Docker on proved gVisor; a trusted head may fall back

gVisor is a second kernel that runs between a container and the host. Each time a workspace opens on Linux, Melian asks the host what it has now, and chooses:

- any head: Docker on gVisor, where [TRUST-26](2026-12-26-the-docker-adapter-what-it-requires-bounds-and-refuses.md)'s conditions hold. Today `Workspace` refuses an untrusted head before it asks any adapter ([TRUST-23](2026-12-26-a-workspace-runs-each-reviewer-command-in-a-machine-of-its-own.md)), so this binds for one only once a contributor's head may open a workspace;
- a trusted head, where they do not: sandbox-runtime ([TRUST-27](2026-12-26-the-sandbox-runtime-adapter.md));
- an untrusted head, where they do not: nothing, and the review reads not reviewed.

This and [TRUST-23](2026-12-26-a-workspace-runs-each-reviewer-command-in-a-machine-of-its-own.md) replace the container with no network that was promised for untrusted heads on 2026-10-03 and never built (coordinator 2026-12-26).

"fallback is fine when --trust head is on, otherwise enforce secure". A resumed run chooses again. `--workspace docker` never falls back. `--workspace sandbox` opens only for a trusted head. Every fallback is recorded with a cause from a closed set, and shown in the verdict, the comment and `melian doctor`.

**The keyring gate.** Under sandbox-runtime a command can read the session keyring of whoever runs Melian. So the shell reviewer never runs there by default until [issue #812](https://github.com/melian-agent/melian/issues/812) lands, a fallback included. The gate lifts only for an open whose kernel check passed.

**In a round.** Where the install succeeded, the containment check proves both adapters' profiles before any login. Where it failed, the round runs `--workspace sandbox --workspace-cause install-failed`, and the check proves the sandbox-runtime profile alone. A failed check ends the round unreviewed, for every head.

**Reuse.** A lens offered the workspace keys the adapter chosen before the run. A run that opened under any other is not reused ([issue #780](https://github.com/melian-agent/melian/issues/780)). A lens not offered it keys none.

Why: Five fix passes on [PR #802](https://github.com/melian-agent/melian/pull/802) each found another thing to deny. A container shows only what is mounted, and gVisor adds a second kernel.

Decided: maintainer 2026-12-12 to 2026-12-20 (cs): "docker route", "802 fallback", "gate per adapter, proved", "only fallback for trusted head", "resume any", "838 install fallback", "838 containment hard", "838 prove both", "838 key the environment"; approaches coordinator, and that doctor alone chooses until [issue #780](https://github.com/melian-agent/melian/issues/780) (2026-12-25, not a ruling); rest builder

State: partly built. Both adapters and the choice, `chooseLinuxAdapter`, exist. Only `melian doctor` asks it, and `melian doctor --workspace` asks about one adapter alone. `melian review` takes no `--workspace` or `--workspace-cause` yet, and nothing records a fallback: both wait for [issue #780](https://github.com/melian-agent/melian/issues/780). The round's install and containment, and the key, are not built

Serves: [promise 13, 17](../promises.md).
