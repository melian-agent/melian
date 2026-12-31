# A lens names the standards it looks up

For [issue #969](https://github.com/melian-agent/melian/issues/969) and [issue #957](https://github.com/melian-agent/melian/issues/957), as [the decision](../decisions/2026-12-28-a-lens-names-standards-it-looks-up.md) sets out.

- Core: `standards: { name: [...] }` in a lens's file, `splitStandard` and `readNamedStandard`, and the list of names in the lens's instructions. Core takes `mdast-util-from-markdown` and `mdast-util-to-string`, which the lockfile already held for `packages/decisions`.
- Pipeline: the `read_standards` tool, the names and hashes in the lens request, the names alone in the policy digest, and `policy` in the account, at payload version 5. `test/fixtures/account-v4/`, recorded by main at `2bf96ecc6`, reopens version 4.
- `melian doctor` has a `lookups` line.
- Melian's own conventions lens names the guidelines and four sections of `AGENTS.md`. A test fails when one of those headings is renamed.
- Two rules about where a test runs are now in Validation in `AGENTS.md`.

## One case, before and after

`main` edits a line of `docs/guidelines/pipeline.md`, which the conventions lens has already read a pull request under.

- **Before,** the lens carried that file. Its policy digest changed, so it read every file of `packages/pipeline` in that pull request again.
- **After,** the lens looks it up, so the files stay read. An edit to the Code section of `AGENTS.md`, which it carries, still makes it read them again.

`splitStandard` in core alone decides what is carried and what is looked up. The instructions, the lens request, the policy digest, `read_standards` and `melian doctor` all take its answer. The input that would show two of them disagree is a heading renamed on `main`: the lens then carries that section again, so the digest must hold its text and not its name. `named-standards.test.ts` holds both. What went away is the 160,000 tokens of rules the lens carried for an average change.

## Mutation proof

[The inventory](2026-12-28-issue-969-named-standards-mutants.json) covers `92e13d5e0...` to the head it names. 323 mutants owe a claim: 315 are killed by a named test that passes unmutated, and 8 are equivalent, each with its reason. 317 ran at `d54bc43ac` and six at the commit after it, which changes tests alone. One mutant, `??` for `&&` in `lens.ts`, is a syntax error as the instrumenter writes it, so it ran with parentheses around it.

`round-account.ts` and `recorded-round.ts` change types alone and owe none.
