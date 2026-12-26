# STORAGE-18. The record store sweeps a killed call's leftovers only when provably dead and its own

A call that is killed leaves temporary files and refs behind. Each name carries a 16-hex owner hash, a process ID and a UUID. The hash is of the host name, plus on Linux the device and inode of `/proc/self/ns/pid`. When that read fails, the leftover is always kept.

Opening the store removes a leftover only if all of these hold:

- its hash matches;
- its process ID is absent from a process table that lists this process too, or is there only as a zombie, a process that has exited;
- it is a kind the store makes;
- `lstat` shows that this user owns it. A system with no user IDs removes nothing.

"Melian does not support sharing a state directory across hosts."

Why: A killed `melian doctor` left a fetch ref that kept objects alive.

Decided: coordinator 2026-11-16, [issue #460](https://github.com/melian-agent/melian/issues/460); maintainer 2026-11-17 (cs) (another user's leftovers; scan growth); that a zombie counts as gone builder 2026-12-25, [issue #880](https://github.com/melian-agent/melian/issues/880)

Serves: [promise 23](../promises.md).
