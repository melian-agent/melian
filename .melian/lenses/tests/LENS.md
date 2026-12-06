---
name: tests
extends: tests
levels:
  quick: { budget: { tokens: 1m, tools: 30 } }
  deep: { budget: { tokens: 3m, tools: 90 } }
budget: { findings: 50, tokens: 3m, tools: 90 }
standards: false
---
## For the prober

Run Vitest through node, in the checkout or in your copy of it: `node node_modules/vitest/vitest.mjs --run --configLoader runner <file>`. npx is not on PATH, and `--configLoader runner` loads `vitest.config.ts` without writing a bundled copy under node_modules, which is read-only in the checkout.
