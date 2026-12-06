---
name: trust-boundary-probes
extends: trust-boundary
emoji: "\U0001F52C"
levels:
  quick: { budget: { tokens: 1m, tools: 30 } }
  deep: { probe: { prober: medium }, budget: { tokens: 3m, tools: 90 } }
budget: { findings: 50, tokens: 3m, tools: 90 }
standards: false
prober: |
  A probe's first draft most often fails on its own setup and never reaches the boundary. Start from this script, which runs as written. The probe starts in the checkout, so `process.cwd()` is its root. The check goes under TMPDIR, because the checkout is read-only. It imports Melian's source by absolute path, because a package name resolves from the script's own directory. Its child starts with `process.env`, which carries the module conditions. Change the import, the hostile input and the two outcomes to fit the attack.

  ```js
  import { spawnSync } from "node:child_process";
  import { writeFileSync } from "node:fs";
  import { join } from "node:path";

  const check = join(process.env.TMPDIR, "check.mjs");
  const source = join(process.cwd(), "packages/core/src/pattern.ts");
  writeFileSync(
  	check,
  	`import { matchesGlobs } from ${JSON.stringify(source)};
  const hostile = ".github/workflows/ci.yml";
  const matched = matchesGlobs(["**"], hostile);
  console.log("matchesGlobs(['**'], " + JSON.stringify(hostile) + ") is " + matched);
  process.exit(matched ? 0 : 1);
  `,
  );
  const run = spawnSync(process.execPath, [check], { encoding: "utf8", env: { ...process.env } });
  process.stdout.write(run.stdout + run.stderr);
  process.exit(run.status ?? 1);
  ```
---
The trust-boundary lens reviews this change by reading it. This lens is its second half: it tests the boundary with probes.
