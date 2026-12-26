# Issue 941: a published review only makes a shared status stricter

For [issue #941](https://github.com/melian-agent/melian/issues/941), stacked on [pull request #944](https://github.com/melian-agent/melian/pull/944). [The decision](../decisions/2026-12-26-publishing-only-makes-a-shared-status-stricter.md) holds the rule and why.

- **Built:** where the base writes `trust.writers: true` out, `melian publish` has every shared review decide the status, by #944's code. Its own review adds only a block that no shared dismissal closes, or that it did not finish.
- **Unchanged:** a repository that shares nothing, a fork's head, and `trust.writers: false`.
- **No stored shape changes.** The rule sits in the provider a publication is handed.

A fresh reader was given only the promises page and a first draft. It found that the draft left a status green under a blocking comment, and that its message for a lost branch would have reopened the hole.

The test of the issue's own example failed on the old code first: `expected [ 'success', 'success' ] to deeply equal [ 'failure' ]`.

## Mutants

[The inventory](2026-12-26-issue-941-publishing-mutants.json) covers `c1b5ff5d6...a79b10488`: 68 mutants, 65 killed and 3 equivalent. Each kill ran alone against its named test, and all 13 named tests pass unmutated. A first run left 18 alive. One showed that nothing held a dismissal of the same finding on other lines, which must not clear a block.
