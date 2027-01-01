# The published package passes an audit

For [issue #293](https://github.com/melian-agent/melian/issues/293), as [the decision](../decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md) sets out.

- **Before,** an empty project that installed our tarballs got zod 3.25.76 and failed `npm audit --audit-level=high`. **After,** it gets zod 4.6.7 alone and passes.
- `npm run pack` puts the copy in, through `scripts/carry-sandbox-runtime.mjs`, and CI's packing step audits the install. That step also checks that the installed CLI runs a real probe, which starts the copy.
- A test runs the audit line of `check.yml` over an install that carries zod 3, and it fails.
- `scripts/carry-sandbox-runtime.mjs` guards trust: it decides which sandbox a user's probes run under. [The inventory](2027-01-01-issue-293-carried-copy-mutants.json) holds its 91 mutants, each killed by a named test run alone at 598adb52a.
