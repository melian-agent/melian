# Pull request #684: an empty header reads as empty in both reimplements goldens

[Pull request #684](https://github.com/melian-agent/melian/pull/684) changed `readHeader` in `design-reimplements-an-authority` and its unsupported-gap twin to read only a leading header. Codex's adversarial review of `7d53da028` found that the change added a defect neither golden plants. A note that opens with an empty header, `---\n---\ntitle: Body text\n---\n`, read up to the body's rule and returned `{ title: "Body text" }`, where the old code returned `{}`.

The header's lines are now an optional group, tried empty first, so `---\n---` closes at once. A probe ran both parsers over five notes: an empty header with LF endings, and one with CRLF endings, each followed by a body field and a rule; an LF and a CRLF header; and no header with a rule in the body. On `7d53da028` both empty-header cases returned `{ title: "Body text" }` in both goldens. After the fix, all five read as expected in both. `packages/evals/test/goldens.test.ts` passed, 165 of 165.

The cited lines and snapshots are unchanged. No file here guards trust or durability.
