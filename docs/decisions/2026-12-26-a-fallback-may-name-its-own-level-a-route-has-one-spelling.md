# CONFIG-15. A fallback may name its own level; a route has one spelling

A fallback is a model or `{ model, thinking }`. A bare one runs at the route's level, and so do `--model` and derived models. Loading refuses:

- a route whose fallback names a level when the route names none;
- a route that names one model twice;
- any model name that is not exactly `provider/model-id`, the values of `--model`, `MELIAN_EVAL_MODEL` and `MELIAN_EVAL_VERIFIER_MODEL` included.

Under `acceptOverridden: false`, a fallback whose level differs from committed policy is dropped.

Why: On 2026-11-15 a Codex outage moved lenses to Opus at `low`, and 13 of 14 such runs made no tool call.

Decided: maintainer 2026-11-16 (rules 1 to 7, [issue #489](https://github.com/melian-agent/melian/issues/489)), 2026-11-17 (a route names its own level) and 2026-12-04 (one model once; one spelling; [PR #536](https://github.com/melian-agent/melian/pull/536)), all (cs); other details coordinator

Serves: [promise 10, 12](../promises.md).
