# STATIC-15. Real signals under a hand mutation run only for a bare `child.kill()`

A signal tells a process to stop. A builder may mutate a file that sends real ones only when all of these hold:

- its only signalling is a `ChildProcess.kill()` with no argument;
- `grep -nE 'process\.kill|SIG[A-Z]+'` finds nothing in it;
- it signals only children the test itself started;
- the run is in a cloud container;
- only mutants with no process ID or signal to change are run;
- the runner stops hung tests by recorded process ID, SIGTERM then SIGKILL, and signals nothing else.

Every other file that signals is proved on a fake `kill`. Melian never signals a negative process ID, 0, -1 or a process group.

Why: A computed `kill(-1)` once ended every process the user owned. A bare `child.kill()` holds nothing to change into that.

Decided: maintainer 2026-11-16 (cs), "A", against the coordinator's recommendation

Serves: none.
