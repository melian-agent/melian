# A Linux workspace checks its convenience writes again after each wrap

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), what a command can write: when Melian looks for `~/.npm/_logs` and `~/.claude/debug`

Status: built for [issue #882](https://github.com/melian-agent/melian/issues/882). The maintainer accepted this race as a named limit of [pull request #802](https://github.com/melian-agent/melian/pull/802) on 2026-12-21, in the coordinator's session, and asked for it to be fixed in its own issue. The issue offered two fixes; this is the first, which its builder recommended. The coordinator, not the maintainer, chose that this closes the limit by a new decision.

## Problem

sandbox-runtime makes `~/.npm/_logs` and `~/.claude/debug` writable on its own, unless a read denial covers them. A workspace that opens `~/.npm` for reading re-opens `~/.npm/_logs` beneath it, so Melian denies writes to each of the two that exists. A write denial of a missing path would make a mount point on the host, so Melian denied only what existed when it built the policy.

sandbox-runtime looks again, with `existsSync`, while it wraps the command, and binds a directory writable if it is there then. A host npm writing its first log between the two looks made `~/.npm/_logs` writable to the command, with no denial in the policy.

## Choice

After each wrap, the command's setup looks again at the paths sandbox-runtime makes writable on its own: those two under each spelling of the home directory, and `/private/tmp/claude`. For any that now exists and that the policy does not deny, it wraps again with a denial added, and runs the command under the last wrap. One cleanup releases every wrap's mount points, since sandbox-runtime keeps them in one set until `cleanupAfterCommand`.

## What remains

- The fix rests on sandbox-runtime deciding its binds when `wrap` runs. In 0.0.81, the version Melian pins exactly, `wrapWithSandboxArgv` does, at `dist/sandbox/linux-sandbox-utils.js` line 1990. A version that decided later, when the command starts, would reopen the race. An upgrade of sandbox-runtime reads that code again, and the test that a directory made during the wrap is denied holds only for Melian's side.
- A directory made after Melian's last look came too late for the wrap the command runs under, which did not bind it.
- Nothing but the list bounds the re-wraps. Each pass adds at least one path the policy did not deny, and the list is fixed when `start` runs: `/private/tmp/claude` and two directories under at most two spellings of the home directory, five paths. So a command is wrapped at most six times, and each extra wrap needs another host process to make one of those paths in between.
- A path Melian denied that another process removes before the wrap gets a mount point on the host for the life of the command, as before this change.
