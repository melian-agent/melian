# A Linux workspace denies reading the directories sandbox-runtime would make writable

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), what a command can write: how Melian keeps `~/.npm/_logs` and `~/.claude/debug` unwritable

Status: built for [issue #882](https://github.com/melian-agent/melian/issues/882). The maintainer accepted this race as a named limit of [pull request #802](https://github.com/melian-agent/melian/pull/802) on 2026-12-21, in the coordinator's session, and asked for it to be fixed in its own issue. The issue offered two fixes. The builder built the first, and all three reviews of [pull request #884](https://github.com/melian-agent/melian/pull/884) found it unsound. The coordinator then chose the second, as an approach and not a ruling, with a short review of the rule by tests on the real sandbox before the pass. The coordinator, not the maintainer, chose that this closes the limit by a new decision.

## Problem

sandbox-runtime makes `~/.npm/_logs` and `~/.claude/debug` writable on its own, unless a read denial covers them. A workspace that opens `~/.npm` for reading re-opens `~/.npm/_logs` beneath it. Melian denied writes to each of the two that existed when it built the policy, since it believed a write denial of a missing path would make a mount point on the host. sandbox-runtime looks again, with `existsSync`, while it wraps the command, so a host npm writing its first log between the two looks made `~/.npm/_logs` writable to the command.

The first fix looked again after each wrap and wrapped again when a directory had appeared. Two defects sank it. A directory that exists during the wrap, is removed before Melian looks, and is made again before the command starts keeps its writable bind, since an absence after the wrap says nothing about what the wrap bound. And sandbox-runtime 0.0.81 counts each wrap and deletes no mount point while the count is above zero, so a command wrapped twice and cleaned once left mount points on the host.

## Choice

Melian asks sandbox-runtime which directories it makes writable for its own convenience. sandbox-runtime exports `getDefaultWritePaths`, the function its wrap calls. With no read rules it names every such directory under the home directory it finds. With a read denial of `/` it names only the writes every sandbox needs. The difference is the convenience directories, today `~/.npm/_logs` and `~/.claude/debug`.

Melian adds those, under each spelling of the home directory, to the policy's read denials, whether or not they exist. sandbox-runtime then leaves a convenience directory out when a read denial names it. It keeps it only when an allowed read at or below that denial, and at or above the directory, reopens it. With the denial at the directory, only a read of the directory itself reopens it. An opened `~/.npm` sits above it, so it does not. Melian wraps once and looks at neither directory.

Right before the wrap, Melian asks `getDefaultWritePaths` again, with the read rules the wrap is given. If it still names a convenience directory, Melian starts no command and says which. This answers the question the wrap answers, at the moment it answers it. A workspace that reads `~/.npm/_logs` itself is refused there. So is a home directory that changed between the open and the start. A read below one of the directories, or of the directory a link there leads to, makes no write, and runs. `~/.claude` is already a path no workspace may read, so at most one directory is ever named.

The answer holds only if what `getDefaultWritePaths` names is what the wrap makes writable. A test on the real sandbox reads the directory above `~/.npm/_logs`, the directory itself, and one under it. The host's directory is written only when `getDefaultWritePaths` names it, which is only for the read of the directory itself.

Three earlier passes compared reads against spellings Melian built by hand, and each round found a spelling they missed: a second home, a link, a home read twice. Asking the authority ends that class. Two probes on the real sandbox, a read of where a link at `~/.npm/_logs` leads and a read of `~/.npm/_logs` under a linked `~/.npm`, left the host unchanged, as the authority predicts.

The cost the issue named for this choice does not hold in 0.0.81: a read denial of a missing path mounts nothing. Tests on the real sandbox opened `~/.npm` and tried the directory in eight states. It was absent throughout, absent at the wrap and made before the start, present, or present and then removed and made again. It was a regular file, a link to a directory elsewhere, or a link whose target appeared before the start. Or `~/.npm` itself appeared before the start. In each, the host's directory stayed unwritten and nothing was left on the host.

`/private/tmp/claude`, which sandbox-runtime makes writable for every command, keeps its write denial where it exists.

## What remains

- The fix rests on three rules of sandbox-runtime 0.0.81, which Melian pins exactly. `getDefaultWritePaths` (`dist/sandbox/sandbox-utils.js` line 548) is what the wrap makes writable, through `defaultWritePathsUnder` (`dist/sandbox/sandbox-manager.js` line 1390). That adds a literal reading only for an entry that is not marked literal, and Melian marks every entry but deny globs, of which a workspace has none. And a read denial of a missing path mounts nothing (`readDenyTargetOf`, `dist/sandbox/linux-sandbox-utils.js` line 1819). An upgrade reads all three again, and the real test checks the first.
- A directory absent at the wrap and made later, before the command starts or while it runs, is readable to the command and never writable, since a denial of a missing path mounts nothing. So a workspace that opens `~/.npm` can read an npm log folder the host first makes while the command runs. That was so before this change for any file under an opened `~/.npm`. Melian could close it by making an empty `~/.npm/_logs` before the wrap, so the denial always mounts, but that writes to the host and is a new mechanism, so this change does not.
- `/private/tmp/claude` made between Melian's look and the wrap would be writable. On Linux, making `/private` needs root.
- The check runs in Melian's process just before the wrap, and sandbox-runtime finds the home directory again inside it. Only code in Melian's own process can change `HOME` between the two.
