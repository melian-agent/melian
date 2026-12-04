# conventions-free-domain-function

Seeded from A1, with B3 and C3, of the [comparison record](../../comparisons/2026-10-04-pr-43.md) for [pull request #43](https://github.com/melian-agent/melian/pull/43): a change that adds a free function over a `Finding`, against the rule in `AGENTS.md` that behaviour belongs to the object it is about. The function's signature is wrapped, the form a line-by-line guardrail cannot see, so only the `conventions` lens, quoting the rule, reports it here.

As first written, `commentLine` put `finding.file` into the link as it stood, so a path such as `src/a#b.ts` linked to `src/a` and no test held a path with `#` or `?`. A live lens rightly reported it, so [issue #666](https://github.com/melian-agent/melian/issues/666) encodes each segment of the path and adds that test, leaving the free function the only defect.
