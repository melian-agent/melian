# LENS-32. The lens roadmap after the review-tool research

This is a plan, not a rule that holds now. For milestone 3:

- a `security` lens beside `trust-boundary`, with stated hand-offs. It covers authorisation, authentication and sessions, cryptography, server-side request forgery, deserialisation and mass assignment, and data exposure;
- deterministic tools (gitleaks, a dependency audit) before lenses, for secrets and dependencies;
- a `contracts` rule on whether a wrapper is faithful to what it wraps, and a `correctness` rule on language pitfalls;
- cleanup and spec-consistency lenses, outside the default tier.

For milestone 4: learning from dismissals, then a source of history.

Why: 63 of 172 CodeRabbit findings fitted no lens, and 13 security findings had no lens asking for them.

State: partly built (only `reimplements-an-authority`; no `security` lens exists in `packages/core/lenses/`)

Serves: [promise 18, 19](../promises.md).
