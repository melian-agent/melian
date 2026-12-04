# The dependency audit passes again: ws and cross-spawn upgraded

[Issue #686](https://github.com/melian-agent/melian/issues/686). On 2026-12-04 the audit in `npm run check` failed on `main` at `7b70a1dd7`, so every gate and every CI run failed. It named two new advisories: GHSA-37g9-w4hg-h9qr, high, in `ws` 8.22.0, which ships through pi-ai's `@google/genai` and `openai`; and GHSA-ghv9-86vm-4v8m, critical, in `cross-spawn` 7.0.6, which only Stryker's `execa` reaches.

Both fixed releases fall inside the ranges the parents declare, so `npm update ws cross-spawn` cleared them with no override: `ws` 8.23.1, published 2026-11-27, and `cross-spawn` 7.1.2, published 2026-11-29, both outside the two-day release-age window. Neither declares an install script. A user who installs the published CLI resolves `ws` from `@google/genai`'s `^8.18.0` and `openai`'s `^8.21.0`, so a fresh install takes the fixed release too.

The picomatch exception, GHSA-fc5q-39xc-vjpf, now matches no advisory at high or above, so it is removed and `.audit-exceptions.json` is empty. The tests in `scripts/check-audit.test.mjs` that used it as the exception matching their recorded npm report now hold it as a fixture of their own. The change guards neither trust nor durability, so it owes no mutation inventory.
