# STORAGE-6. A lens run's key is what ran, and caller context stays out

A lens run is reused by its own request key. The key holds:

- the lens and its version, level, band, escalation, reasoning level and resolved models;
- its instructions, rendered under a fixed nonce, with enclosing functions, standards by text, source and trust, and any sections handed to it;
- the wording for injection policy, failover and probing;
- every tool, with its description, schema and limits;
- its rules, severities and budgets;
- base and head, and in an owed-only round, the hash of its answer;
- Melian's code and install ([STORAGE-7](2026-12-26-code-versions-come-from-recorded-module-hashes.md), [STORAGE-8](2026-12-26-request-keys-hold-melians-whole-install.md)).

Who set the route, and which credential paid, stay out. Caller context and the Enola graph sit under `bestEffort`, one of the four exclusions. A repeat review attaches to the first call's task, and takes its notes on callers from that task's stored input.

A probing run's key names its whole probing environment as one value: writer, policy word, time limit, grant and host. A planner is also shown the decisions at base and the earlier findings. Those are to stay out of the key too (maintainer 2026-11-13). On `main` they are in it.

Why: A completed task kept enforcing old standards.

Decided: maintainer 2026-11-08 ([issue #243](https://github.com/melian-agent/melian/issues/243)) and 2026-11-09 ([PR #296](https://github.com/melian-agent/melian/pull/296)), builders' sessions, 2026-11-13 (cs) (the planner's context stays out) and 2026-11-14 (enclosing functions); instrumenter coordinator 2026-11-16 ([PR #492](https://github.com/melian-agent/melian/pull/492)), its limits accepted by the maintainer; rest builder or not recorded

State: built, except that the planner's context is still in the key

Serves: [promise 7](../promises.md).
