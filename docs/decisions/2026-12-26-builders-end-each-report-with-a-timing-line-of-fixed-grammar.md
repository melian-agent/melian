# PROCESS-15. Builders end each report with a `Timing:` line of fixed grammar

Every report a builder posts on its pull request ends with a `Timing:` line, so the time GitHub cannot see is counted. AGENTS.md, Work from issues, gives its form. An item the script cannot read is listed and never counted.

Why: Hours passed between commits with nothing visible, and a count over 20 merged pull requests found 16 lines the script could not read.

Decided: the line maintainer 2026-11-04; a fixed form asked for by the maintainer 2026-11-13 (cs), [issue #401](https://github.com/melian-agent/melian/issues/401); its details not recorded

Serves: none; it says how the team works.
