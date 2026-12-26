# CONFIG-1. A head's change to an analyser's configuration draws a policy notice, and the head's copy still runs

A policy notice is a finding that asks a person to read a change to the rules. `guardrails.policy-change-review` raises one for a changed analyser configuration file, such as `biome.json`. It does so at `analyserSeverity`, default P1, which blocks. A folder that turns the guardrail off draws none, for these files and for Packwerk's. The head's copy of the file still runs, except that Enola's own policy files come from the base ([STATIC-2](2026-12-26-static-enola-runs-under-the-bases-enola-policy.md)).

**Packwerk** is a tool that Enola reads configuration for. Its files are `packwerk.yml`, and each Packwerk module's `package.yml` and `package_todo.yml`. The Enola check raises the notice for each one that Enola read at base or head and that the head changes, adds, deletes or renames. The modules are those with `props.packwerk: true` in Enola's `facts.jsonl`. If that file is missing or unreadable, the check fails.

This notice uses the folder's `severity`, default P2, so it asks for an acknowledgement. It carries the guardrail's ID. It resolves under both the `guardrails` and `static.enola` checks, and the stricter result stands. A Packwerk path that is a symlink at either revision, or lies under one, draws it whatever the change touched. Its trigger then hashes both trees.

Why: A head must not switch off the checks that review it. Enola read a head's `enforce_dependencies: false` silently ([PR #534](https://github.com/melian-agent/melian/pull/534)).

Decided: Packwerk at acknowledge: maintainer 2026-11-18, [issue #538](https://github.com/melian-agent/melian/issues/538); the file list, link trigger and dual resolution coordinator (ratified); base rule not recorded

State: built. Open limits: links out of the repository ([issue #606](https://github.com/melian-agent/melian/issues/606)), merged severity under split tables ([issue #607](https://github.com/melian-agent/melian/issues/607))

Serves: [promise 15](../promises.md).
