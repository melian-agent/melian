# TRUST-14. A round proves probe containment before any login, and fails a level that cannot probe

The round job installs bubblewrap, socat and ripgrep. Then it runs `scripts/round-probe-containment.mjs`, before any step holds a secret. The script plants canary values and runs a real probe. The round ends unreviewed if the probe does any of these:

- reaches a canary through its environment, its arguments or any file it can read;
- writes outside its folder;
- reaches TCP, DNS, a proxy, sudo, SysV IPC or a listener on a real network interface;
- has any network address but loopback;
- sees a variable outside an exact list, or lacks one on it;
- can read a file outside `publicRoots` that holds text shaped like a login.

The step proves that the routes it tries are shut. It does not prove that no escape exists.

The round runs with `--require-probes`. Under it, a level that should probe and cannot, or that leaves an attack inconclusive, records `failed`. The level a quick run could move up to is checked before the quick run starts, and fails the lens too. The cause is one of a closed set of twelve, `ProbeGapCause`, and `scripts/round-probe-gaps.mjs` logs it.

Why: Without the sandbox, a missing `unshare` would turn `melian/review` green on a head no probe touched.

Decided: maintainer 2026-11-16 (cs), [issue #505](https://github.com/melian-agent/melian/issues/505): "absolutely, but install the sandbox, the whole point is to be a full, parity review that runs safely."; the script's details coordinator

Serves: [promise 13, 17](../promises.md).
