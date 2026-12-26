# Docker runs runsc only at an absolute path

Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), the fourth availability condition and the `runsc` lines of its Keys section

Status: for [issue #863](https://github.com/melian-agent/melian/issues/863), which holds one finding from the last round on [pull request #838](https://github.com/melian-agent/melian/pull/838). The maintainer ruled on 2026-12-20, in the coordinator's session, that a finding from that round is settled in the adapter's code, not in the decision, and read this finding the same day. The coordinator chose, as an approach, to land the rule as a module of its own before the adapter of [issue #836](https://github.com/melian-agent/melian/issues/836). Nothing calls the module yet; the adapter will.

Choice: Melian takes Docker's `runsc` runtime only when its entry's `path` is absolute, and runs `runsc --version` at that path with an empty environment. A `path` that is not absolute fails the fourth availability condition with the closed cause `runsc-relative-path`. A trusted head falls back to sandbox-runtime and an untrusted head opens nothing, as for `runsc-no-path`.

Why: Docker's `daemon.json` accepts a bare name, such as `"path": "runsc"`, which the daemon looks up on its own `PATH`. If Melian ran the same text, Node would look it up on Melian's `PATH`, which the caller sets. That can run a different binary from the daemon's, on the host, outside any sandbox, and as root when Melian runs as root. Its answer would then stand in for gVisor's release in the adapter's `kind`, the key that decides whether a kept prepare result or a lens run is reused. The decision already finds the Docker client only at fixed paths, never on `PATH`. This gives `runsc` the same rule.

## The fourth condition, as amended

The daemon's runtimes include `runsc`, with a `path` that is absolute. `RunscRuntime.find`, in `packages/pipeline/src/docker-runsc.ts`, reads the entry from `docker info`'s JSON and fails with one of four closed causes, which `runscCauses` lists:

- `runsc-missing`: the daemon lists no `runsc` runtime, or its answer holds no runtimes;
- `runsc-no-path`: the entry names no `path` string, such as a containerd shim entry with only a `runtimeType`;
- `runsc-relative-path`: the `path` is not absolute, such as `runsc`, `./runsc`, `../bin/runsc` or an empty string;
- `runsc-no-release`: `<path> --version` exited non-zero, failed to start, passed its deadline, or wrote more than 64 KiB to either stream. It also failed if its first line was not `runsc version <release>`, where the release is 1 to 128 printable ASCII characters with no space.

The first two causes name what the decision already said, and `runsc-missing` gives a closed code to the reason it gave in words. For each, a trusted head falls back to sandbox-runtime and an untrusted head opens nothing, and the reason names which failed.

## What decides absolute

`path.posix.isAbsolute` decides, which Node's path module answers for a POSIX path. It reads a path as absolute when it starts with `/`. The module does not resolve the path or read the filesystem. Melian runs the path's text byte for byte, as the daemon reported it, and keeps that text as the runtime's `path`:

- **A path with `..` segments**, such as `/usr/local/../bin/runsc`, is absolute and runs as given. The kernel resolves the segments when it runs the binary, as it does when the daemon runs the same text, so both reach one file.
- **A symbolic link** at an absolute path runs its target, again as the kernel resolves it for the daemon. The runtime keeps the link's path, not its target's. The release the target prints goes into the `kind`, so a link moved to another release gives another key. A link moved to a binary that prints the same release is the machine owner's choice, as [the decision's limit on the daemon's configuration](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md#known-limits) says.

`execFile` gets the absolute path and `env: {}`, so Node looks nothing up on `PATH`. No variable of the reviewer's reaches the binary, except `NODE_V8_COVERAGE` under a coverage run, as What it gives up says. A path holding a NUL makes `execFile` throw before anything starts; Melian reads that as `runsc-no-release`.

## What the release may hold

The release goes into the `kind` and, as validated release fields, into a shared record and a round's comment. So Melian takes only 1 to 128 printable ASCII characters, `\x21` to `\x7e`, and reads anything else as `runsc-no-release`. A terminal escape, a control character or a character past ASCII never reaches a key or a comment. Each stream is bounded at 64 KiB, and one byte more fails the call, so a binary cannot make Melian hold an unbounded answer.

## The deadline

The call has a deadline of 30 seconds. `execFile`'s own timeout sends SIGTERM once, so a binary that ignores it ran on, and a child it started kept running after the call returned. At the deadline Melian stops the binary and every program below it by recorded pid, through core's `stopTreeWithin`, the stop `git()` uses too: SIGTERM, a wait of at most a second, then SIGKILL. Every read of the process table must start within ten seconds of the deadline, so a slow `ps` cannot hold the call. Melian then calls the binary's own `kill()`, closes both pipes and returns `runsc-no-release`. A run past its deadline never yields a release, even when the binary printed one first. So the call returns within about 40 seconds of its start, plus one read of the table.

Three limits remain. Core's `git()` has the first two:

- The stop signals nothing once Node has reaped the binary, since its pid could then be another process's. A child whose parent already exited when the deadline arrives is not found and runs on.
- When the process table cannot be read, or its ten seconds run out, the stop signals nothing more, and only the binary's own handle gets SIGTERM. A binary that ignores SIGTERM then runs on, with every child it started.
- A binary that writes more than 64 KiB to either stream is ended by `execFile`'s own output bound, which signals the binary alone. A child it started runs on, and the call returns `runsc-no-release` at once. The maintainer named this a limit on 2026-12-21, in the coordinator's session: "869 output limit named". Six other source files that cap output with `execFile` have the same gap. [Issue #888](https://github.com/melian-agent/melian/issues/888) builds one capped runner, in core, that stops the whole tree for all five.

In both cases Melian still returns without a release. The binary is the one the daemon names, which is the machine owner's.

## Keys, as amended

The `kind` holds the `runsc` entry's path as the daemon reported it, which this rule makes absolute, and `runsc`'s release, the word `runsc --version` printed after `runsc version `, run at that path with an empty environment. Both come out of one `RunscRuntime`, which only `RunscRuntime.find` builds, so no caller can put a path in the `kind` without the release that path printed. The identity guideline's rows do not change here, since no key holds the runtime until the adapter builds its `kind`.

## What it gives up

- A daemon configured with a bare `runsc` name, which Docker accepts, gets no Docker workspace from Melian: a trusted head falls back and an untrusted head opens nothing. Its owner writes the absolute path in `daemon.json` to use it. A round's runner is unaffected, since its install step writes the absolute path of the binary it installed.
- Node adds `NODE_V8_COVERAGE` to a child's environment when the parent runs under it, it holds a directory path, and Melian sets it nowhere. Node's documentation says so: "`NODE_V8_COVERAGE` will automatically propagate to subprocesses", in [the command-line options](https://nodejs.org/docs/latest-v22.x/api/cli.html#node_v8_coveragedir). So `env: {}` is empty except for that variable, when a coverage run starts Melian. The coordinator chose, as an approach, to name this as a limit rather than strip the variable; the maintainer has not ruled on it. A test in `packages/pipeline/test/docker-runsc.test.ts` runs a binary with the variable unset and set in the parent, and pins what the child sees each time.
- A rootless Docker daemon runs in a mount namespace of its own, where an absolute path can name another file than it does for Melian. The kernel check, which runs in a container under that daemon, still proves the kernel is gVisor's; only the release in the `kind` could then come from another binary. That daemon and its configuration are the machine owner's, as the decision's known limits say.
