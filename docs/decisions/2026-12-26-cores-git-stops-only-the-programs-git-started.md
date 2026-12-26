# TOOLING-15. Core's `git` stops only the programs git started

Git starts other programs, such as ssh. At a deadline or an output bound, core's `git` reads the process table once, before git is reaped. It records git's descendants, each with its start time and command. `terminateRecorded` sends each recorded process SIGTERM, then SIGKILL. It reads the table again before each signal, and signals only a process that still matches.

It never signals itself, its ancestors, a process group, or a process ID of 1 or below, by any path. It neither signals nor waits for a zombie, a process that has exited and not been reaped. The code that chooses what to signal, in `process-tree.ts`, is the one copy for all of Melian. The mutation check's supervisor still reads the process table itself. On macOS the mutation check's supervisor also stops only processes it recorded, and that is enough, as a stated limit.

If the process table cannot be read within five seconds, or git has already exited, Melian guesses no process, signals nothing below git, and says that programs may still be running. A stop takes ten seconds at most, so a call ends within about fifteen seconds of its deadline. A write whose push was stopped says the push may have landed.

Three limits are accepted. A program that left git's tree before the stop, such as a credential daemon, keeps running. So does one that git starts during the one read of the table, about 20 ms, and the call does not say so. A process that ignores SIGKILL counts as ended ([issue #507](https://github.com/melian-agent/melian/issues/507)).

Why: Ssh and credential helpers outlived git, and a group kill once took down every process the user owned.

Decided: approach, the five and the ten seconds coordinator 2026-11-16, [issue #480](https://github.com/melian-agent/melian/issues/480); maintainer 2026-10-21 (never a group; recorded processes are enough), and 2026-11-16 (cs) (the window of one `ps`, [PR #498](https://github.com/melian-agent/melian/pull/498); [issue #507](https://github.com/melian-agent/melian/issues/507)'s limits; the match by command)

Serves: [promise 23](../promises.md).
