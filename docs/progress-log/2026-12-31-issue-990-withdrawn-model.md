# A withdrawn model moves a lens on

For [issue #990](https://github.com/melian-agent/melian/issues/990), its first part, as [the decision](../decisions/2026-12-31-a-withdrawn-model-fails-over.md) sets out. Codex's review of [pull request #985](https://github.com/melian-agent/melian/pull/985) met the refusal first.

- **Before,** a review whose design lens is routed to `gpt-5.6-sol`, then Opus, ended with "lenses did not finish". **After,** Opus answers.
- One rule changed, in `isFailoverError`. Each caller asks it, so none keeps an answer of its own.
- Five tests failed first: the three forms of the message, a lens in a whole review, and a prober in a whole review. Five messages that only resemble it hold the match narrow.
- The review of record found that a third form of the message, a JSON body, still failed the lens, and that the decision promised a lineage that is not recorded. The form is matched now, and the decision says what is so.
- `packages/pipeline/src/harness.ts` guards trust, since it decides which model judges. [The inventory](2026-12-31-issue-990-withdrawn-model-mutants.json) holds nine mutants, all killed at `80fc52fe9`. The enumerator lists none for the call itself; the five tests above failed without it.
