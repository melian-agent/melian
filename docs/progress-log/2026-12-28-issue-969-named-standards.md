# A lens names the standards it looks up

For [issue #969](https://github.com/melian-agent/melian/issues/969) and [issue #957](https://github.com/melian-agent/melian/issues/957), as [the decision](../decisions/2026-12-28-a-lens-names-standards-it-looks-up.md) sets out.

- Core: `standards: { name: [...] }` in a lens's file, `splitStandard` and `readNamedStandard`, and the list of names in the lens's instructions. Core takes `mdast-util-from-markdown` and `mdast-util-to-string`, which the lockfile already held for `packages/decisions`.
- Pipeline: the `read_standards` tool, the names and hashes in the lens request, the names alone in the policy digest, and `policy` in the account, at payload version 5. `test/fixtures/account-v4/`, recorded by main at `2bf96ecc6`, reopens version 4.
- `melian doctor` has a `lookups` line.
- Two rules about where a test runs are now in Validation in `AGENTS.md`.
