# A sandboxed command reaches no kernel keyring

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), the known limit on the host's session keyring
Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), the keyring gate under sandbox-runtime
Amends: [Probes run under sandbox-runtime](2026-11-07-probes-run-under-sandbox-runtime.md), what starts bubblewrap on Linux
Amends: [A producer's code version comes from recorded module hashes](2026-11-18-code-versions-from-recorded-hashes.md), "How it is built", which lists the modules TypeScript reaches and now the scripts they start too

Status: a builder agent's choice of means, for [issue #812](https://github.com/melian-agent/melian/issues/812). That the gap must close before the shell reviewer runs by default on a Linux host is the maintainer's ruling of 2026-12-15, in the coordinator's session.

## Problem

Linux keeps some secrets in keyrings: objects of the kernel, and no files. A program inherits the session keyring of the one that started it, and some programs keep a login there, as Kerberos can. sandbox-runtime denies paths and gives a command its own namespaces. Neither touches a keyring.

Example: a process stored a fake key in its session keyring and started the sandbox that Melian uses. A command inside asked the kernel for the key by name, and printed it. What a command prints reaches a model, and can reach a pull request.

**A probe could do the same.** It runs in the same sandbox, and the trust-boundary probes lens runs by default. The issue names the workspace alone.

## Choice

On Linux, sandbox-runtime starts Melian's script, `packages/pipeline/bin/bwrap-without-keyrings`, in place of bubblewrap. The script starts bubblewrap with one more option, a seccomp filter. The filter refuses the three calls that reach a keyring, `add_key`, `request_key` and `keyctl`, and allows every other. `RuntimeSandbox` names the script, so probes and workspaces share the one rule.

- **The refusal reads as a kernel with no keyrings,** `ENOSYS`, so a program that can do without one does.
- **Each architecture's own numbers are refused,** those a 32-bit program uses on a 64-bit kernel included. A call made as an architecture the filter does not know ends its process.
- **It fails closed.** bubblewrap starts nothing when it cannot load the filter. Where the script is missing or cannot be run, no probe runs and no workspace opens, and the reason says so.
- **bubblewrap reads the option itself.** sandbox-runtime takes the program's path as a setting, so nothing is cut into the command line it builds. It may hold the mounts open for bubblewrap as descriptor 9, so the script has the shell pick a free one for the filter.
- **The environment cannot steer the script.** sandbox-runtime also starts it on the host, with all that Melian's own environment holds, to ask for a version. So bash runs with `-p`, and reads neither the startup file `BASH_ENV` names nor a function the environment defines.
- **A changed script counts as changed code.** TypeScript lists no file that a module starts by its path. So `scripts/code-hashes.mjs` names the script under `probe.ts`, and each producer that reaches `probe.ts` records the script's hash with the rest. Without that, a changed filter would leave an old probing run's key as it was, and the run would be reused.

With this the gate lifts under sandbox-runtime, as the Docker decision says it does once [issue #812](https://github.com/melian-agent/melian/issues/812) lands.

## What was not chosen

- **A new, empty session keyring.** The process keeps its user's rights. In a run, one with a new session keyring linked the user's own keyring into it and read a key there. And no program that starts one is on every host.
- **A filter from libseccomp, or a helper of our own.** Each is one more program to install or to trust. The filter is 21 instructions, and a test reads them as the kernel does.

## What it gives up

- **A command with a very long list of folders does not start,** with this or without it: `unshare` keeps sandbox-runtime from opening the file it puts such a list in. [Issue #1016](https://github.com/melian-agent/melian/issues/1016) takes it.
- **A command still sees the names of keys,** and their sizes, in `/proc/keys`. It cannot read one. sandbox-runtime mounts `/proc` after every denial, so no denial hides the file.
- **The kernel can use a key by its number as a cipher's,** through an `AF_ALG` socket. That does not print a key. Nobody tried what it gives away.
- **The three calls are refused to the code under review as well,** so a repository that tests keyrings sees those tests fail in a probe.
