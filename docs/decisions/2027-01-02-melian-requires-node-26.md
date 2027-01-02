# Melian requires Node 26.13.0 or later

Supersedes: [The Node floor follows the npm libraries](2026-12-05-node-floor-follows-the-npm-libraries.md)
Amends: [CI runs Node 26 alone](2026-12-06-ci-runs-node-26-alone.md), what `engines` allows, what is lost, and what a customer on an older Node gets
Amends: [A tool download is read whole before it is written](2026-11-15-tool-download-read-whole.md), its reason and "When to revisit"
Amends: [melian/review on merge groups](2026-10-22-melian-review-on-merge-groups.md), the required contexts
Amends: [A round records its comment's body as a status](2026-11-14-round-records-its-comment-body.md), the contexts branch protection requires

Status: for [issue #722](https://github.com/melian-agent/melian/issues/722). The maintainer ruled on 2026-12-06, in the coordinator's session, "latest node lts only", for CI, and the issue has the package say the same. The number 26.13.0 is a builder agent's choice, which the coordinator agreed on 2027-01-02. The maintainer reads it with the `engines` lines.

## Problem

CI has run Node 26 alone since 2026-12-06, while the package still allowed Node 22 and 24. So Melian claimed two lines that nothing tested. The code kept work that only those lines needed, and nothing could show that it still worked.

## The rule

The root and Melian's eight packages declare `"node": ">=26.13.0"`, and so do their lockfile entries. `melian doctor` asks `semver` whether the running Node satisfies that range, read from one constant that a test holds equal to the root's `engines.node`. A test also holds every Node that `check.yml` sets up to 26.

**Why 26.13.0, and not 26.0.0.** It is the first release of the line with long-term support. And two early releases of 26, 26.2.0 and 26.3.0, still have the fault that the tool download worked around. A server sent 8 MiB and closed the connection, while the reader paused after each chunk:

| Node | undici it bundles | The download |
| --- | --- | --- |
| 22.23.5 | 6.29.1 | crashed the process |
| 24.15.0 | 7.24.4 | read whole |
| 26.0.0, 26.1.0 | 8.0.2, 8.2.0 | read whole |
| 26.2.0, 26.3.0 | 8.3.0 | crashed the process |
| 26.3.1 to 26.9.0 | 8.5.0 to 8.10.2 | read whole |
| 26.13.0 | 8.12.2 | read whole |

undici fixed it in 8.4.1. A release that read whole here could still have the fault, since this tried one size and one pace.

## What goes, and what stays

- **The filter for Node 22's SQLite warning goes.** No release of 26 that was tried prints it, from 26.0.0 on. CI's check that the installed CLI writes nothing to standard error now covers all of it.
- **The tool download still reads the archive whole.** Its first reason is gone, and its second is not: a download whose digest is wrong writes nothing. Streaming would save nothing that an archive of at most 128 MiB needs.
- **`main` requires `check (26)` and `melian/review`.** Two older decisions still named `check (22)` and `check (24)`.

## What this gives up

**A user on Node 22 or 24 must upgrade.** npm refuses the install where `engine-strict` is set, as it is in this repository, and otherwise only warns. `melian doctor` then fails its `node` line and names the range.
