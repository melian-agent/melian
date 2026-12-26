# TOOLING-2. The `Decider` port lives in core; vendor limits are data

A decider is a small model that answers a fixed question ([CONFIG-6](2026-12-26-decision-models-advise-and-the-fast-tier-never-waits-on-one.md)). Its interface is in `packages/core/src/decider.ts`, and its adapters are in `packages/decisions`. A vendor's limits are data, not code.

Why: Core depends on interfaces alone. Vendor limits change over time, and code should not.

State: partly built (the port, `fallback` and `recorded` exist; the data on vendor limits waits for milestone 4)

Serves: none.
