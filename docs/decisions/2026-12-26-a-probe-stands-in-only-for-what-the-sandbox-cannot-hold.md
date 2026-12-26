# TRUST-18. A probe stands in only for what the sandbox cannot hold

The wording for planners and probers asks that a probe run the head's real code at every step that can run in the sandbox. It "stands in only for infrastructure that cannot exist there, such as the runner, the upload service and a real login, and says which hops ran and which were stood in for". The wording also asks for the cause to be placed in the file whose code is wrong.

Why: In the first live measurement, probers skipped six of nine attacks, and cited the workflow instead of the script that leaked.

Decided: maintainer 2026-11-16 (cs), [issue #511](https://github.com/melian-agent/melian/issues/511); wording builder's

Serves: [promise 18](../promises.md).
