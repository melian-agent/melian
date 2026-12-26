# TRUST-15. Probes run under pinned sandbox-runtime over the head's tracked tree

A probe is a small script a reviewer writes to test a claim against the head's real code. It runs under `@anthropic-ai/sandbox-runtime` 0.0.81, with:

- no network;
- a scratch `HOME` and `TMPDIR`, and writes only there;
- only `PATH`, `HOME`, `TMPDIR` and `LANG` from Melian. sandbox-runtime adds about 30 of its own, such as its proxy settings. [TRUST-19](2026-12-26-a-probe-runs-host-node-and-git-and-resolves-workspace-imports.md) adds two more.

**What it reads.** The head's tracked files, the dependency install, Node, the sandbox's helpers, and the system's program and library directories. [TRUST-19](2026-12-26-a-probe-runs-host-node-and-git-and-resolves-workspace-imports.md) and [TRUST-20](2026-12-26-probes-may-run-up-to-eight-pinned-tools-the-base-names.md) add git and pinned tools. `.npmrc`, `.env*`, `.git`, `melian.secrets.yaml` and `melian.local.yaml` are denied at any depth. Node's own `etc` and npm's built-in `npmrc` are denied too, since they can hold a registry token.

**What the base may add.** `probe.read` in the base's policy names relative paths, `node_modules` by default. They are copied or linked in, never granted live. The limits are 50,000 entries, 512 MiB and 60 s a probe. FIFOs, sockets and devices are refused (`invalidProbe`).

**Links.** A head is refused when one of its links leaves the tree, reaches its root, enters a `node_modules`, dangles past `..` or loops. Linking the installed dependencies never writes through a link. It checks each folder just before it makes it, and stops at the first failure. The static checks' worktrees use the same code.

**Which heads.** Probes run only for a writer's head with `trust.writers` not false, or for a `--trust-head` head. Without the sandbox they do not run. It exists on macOS and Linux only. Melian ends a probe by its recorded process ID.

**Named limits.** A probe shares the machine's kernel and can read `/sys`. It has no CPU or memory limit but its time.

Why: Lenses never run anything, and [PR #275](https://github.com/melian-agent/melian/pull/275)'s leak was found only by running Biome.

Decided: maintainer 2026-11-07 ([issue #285](https://github.com/melian-agent/melian/issues/285)), and 2026-11-08 and 2026-11-09 in builders' sessions (the second, that linking never writes through a link); copy bounds builder, approved by the coordinator 2026-11-14 (ratified)

Serves: [promise 17, 18](../promises.md).
