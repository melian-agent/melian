# CI runs Node 26 alone

Amends: [the check's Linux jobs run on 16 vCPU](2026-11-18-check-runs-on-16-vcpu.md), the Linux jobs, now `check (26)` alone
Amends: [the macOS tests run beside the Linux jobs](2026-11-20-macos-tests-run-beside-linux.md), the Node line, now 26: `test (macos, 26)` and `check (macos, 26)`, comparing the Node 26 Linux report

Choice: Melian's CI runs one Node line, Node 26, the newest LTS line. `check.yml`'s Linux job runs `check (26)` alone, and its macOS jobs, `test (macos, 26)` and `check (macos, 26)`, run Node 26. The `melian round` and `melian review group` workflows pin Node 26 too, so the probe-containment proof in `check (26)` runs on the Node the round job runs. The `engines` field still allows Node 22.19 or later; raising it to Node 26 is a later change.

Why: the maintainer ruled on 2026-12-06, in the coordinator's session, "latest node lts only", and asked for the change to be fast-tracked. Until then every push ran the whole gate three times, on Node 22, 24 and 26, so two runs of each three bought only coverage of older Node lines. Node 26 bundles npm 11.21, which reads `min-release-age`, so CI no longer installs npm 11 by hand.

What is lost: a defect that shows only on Node 22 or 24 now goes unseen until someone reports it. Two are known. Node 22 prints a SQLite warning that `packages/cli/src/warnings.ts` drops, and the published-CLI step no longer proves the drop. Node 22's and 24's undici crash when a connection closes on a paused body, which `packages/pipeline/src/tool-cache.ts` avoids, and no CI job now runs on that undici.

A customer on Node 22 or 24: Melian still installs and runs there, since `engines` allows it, but no CI run tests it. Move to Node 26 where you can, and report a failure that appears only on an older line. Once `engines` requires Node 26, an older Node refuses to install Melian.
