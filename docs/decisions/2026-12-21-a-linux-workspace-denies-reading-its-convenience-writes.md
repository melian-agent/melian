# A Linux workspace denies reading the directories sandbox-runtime would make writable

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), what a command can write: how Melian keeps `~/.npm/_logs` and `~/.claude/debug` unwritable

Status: built for [issue #882](https://github.com/melian-agent/melian/issues/882). The maintainer accepted this race as a named limit of [pull request #802](https://github.com/melian-agent/melian/pull/802) on 2026-12-21, in the coordinator's session, and asked for it to be fixed in its own issue. The issue offered two fixes. The builder built the first, and all three reviews of [pull request #884](https://github.com/melian-agent/melian/pull/884) found it unsound. The coordinator then chose the second, with a short review of the rule by tests on the real sandbox before the pass. The coordinator, not the maintainer, chose that this closes the limit by a new decision.

## Problem

sandbox-runtime makes `~/.npm/_logs` and `~/.claude/debug` writable on its own, unless a read denial covers them. A workspace that opens `~/.npm` for reading re-opens `~/.npm/_logs` beneath it. Melian denied writes to each of the two that existed when it built the policy, since it believed a write denial of a missing path would make a mount point on the host. sandbox-runtime looks again, with `existsSync`, while it wraps the command, so a host npm writing its first log between the two looks made `~/.npm/_logs` writable to the command.

The first fix looked again after each wrap and wrapped again when a directory had appeared. Two defects sank it. A directory that exists during the wrap, is removed before Melian looks, and is made again before the command starts keeps its writable bind, since an absence after the wrap says nothing about what the wrap bound. And sandbox-runtime 0.0.81 counts each wrap and deletes no mount point while the count is above zero, so a command wrapped twice and cleaned once left mount points on the host.

## Choice

Melian adds `~/.npm/_logs` and `~/.claude/debug`, under each spelling of the home directory, to the policy's read denials, whether or not they exist. sandbox-runtime's own rule then answers: `getDefaultWritePaths` leaves out a convenience directory that a read denial names, unless an allowed read at or below that denial, and at or above the directory, reopens it. With the denial at the directory, only a read of the directory itself reopens it. An opened `~/.npm` sits above it, so it does not. Melian wraps once and looks at neither directory.

An allowed read of one of the two does reopen it, so Melian refuses a workspace that opens it. A read below one does not reopen it, in the code and in the probes. Melian refuses that too, as a margin that costs a workspace nothing it needs. Both refusals hold under every spelling of the home directory Melian knows. Melian resolves a read through its links before it compares, so it resolves each of the two as well, and compares resolved against resolved. `~/.claude` is already a path no workspace may read.

Resolving both sides closes no hole that the probes found. The probes ran on the real sandbox as an ordinary user. Before this change, two reads opened: the directory `~/.npm/_logs` links to, and `~/.npm/_logs` where `~/.npm` links elsewhere. In both, the command's writes through the link went to its scratch. Its writes to the resolved directory were refused. The host was unchanged, with or without the resolved spelling in the read denials. sandbox-runtime reopens the write only for a read at or under the spelling under the home directory. The refusal keeps the rule true, whatever sandbox-runtime does with a link.

The cost the issue named for this choice does not hold in 0.0.81: a read denial of a missing path mounts nothing. Tests on the real sandbox opened `~/.npm` and tried the directory in eight states. It was absent throughout, absent at the wrap and made before the start, present, or present and then removed and made again. It was a regular file, a link to a directory elsewhere, or a link whose target appeared before the start. Or `~/.npm` itself appeared before the start. In each, the host's directory stayed unwritten and nothing was left on the host. A command can no longer read the host's npm or Claude logs that exist when it is wrapped; its `HOME` is its scratch, so it has no reason to.

`/private/tmp/claude`, which sandbox-runtime makes writable for every command, keeps its write denial where it exists.

## What remains

- The fix rests on two rules of sandbox-runtime 0.0.81, which Melian pins exactly: `getDefaultWritePaths` drops a convenience directory a read denial names (`dist/sandbox/sandbox-utils.js` line 548), and a read denial of a missing path mounts nothing (`readDenyTargetOf`, `dist/sandbox/linux-sandbox-utils.js` line 1819). An upgrade reads both again.
- A directory absent at the wrap and made before the command starts is readable, not writable, to the command, since a denial of a missing path mounts nothing. Before this change the whole of an opened `~/.npm` was readable, its logs included.
- `/private/tmp/claude` made between Melian's look and the wrap would be writable. On Linux, making `/private` needs root.
- Resolving a path cannot see through a bind mount. A read of a directory where `~/.npm/_logs` is mounted opens. Only root on the host can make such a mount, and a pull request's head cannot.
- A link made after Melian resolves a read is resolved again by nobody. A link at `~/.npm/_logs` or `~/.npm`, made between the check and the wrap, leaves the state the probes above tested, and the host was unchanged. A link whose target appears after the wrap was among the eight states, and the host was unchanged there too.
