# TOOLING-8. Melian's own `tools.yaml` pins every external tool

The root `tools.yaml` is Melian's. A reviewed repository never supplies one. Each pin holds a version, and a URL and SHA-256 for each platform. It is held to the release-age window in Melian's own `.npmrc`, shipped as `release-policy.npmrc`. A bump is a reviewed pull request. A tool whose configuration loads repository code comes from the checkout's lockfile install or Melian's copy, never the host's.

Planned for milestone 3: Opengrep, with no rules shipped at first, and gitleaks as the fast tier's check for secrets. Never ship Semgrep's registry rules: their licence forbids it.

Why: A tool that changes version changes what it finds, which breaks finding identity. A program on the host is outside the trust boundary.

Decided: not recorded

State: built; only Enola is pinned. The container promised on 2026-10-03 for untrusted heads was never built. The workspace decisions of 2026-12-12 and 2026-12-16 replace it ([TRUST-23](2026-12-26-a-workspace-runs-each-reviewer-command-in-a-machine-of-its-own.md), [TRUST-24](2026-12-26-a-linux-workspace-opens-under-docker-on-proved-gvisor.md); coordinator, 2026-12-26, not a ruling)

Serves: [promise 4, 17, 19](../promises.md).
