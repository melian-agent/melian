# CONFIG-8. Routes and their policy come from the committed root; a deterministic resolver plans

A route says which model a role runs on. A tier (`light`, `medium`, `heavy`) is a class of model that a route fills. "Which model plays which role is a lookup, never a model's judgement."

- **Where a route comes from.** A pull request reads policy and routes from the base. Two preference files may override the committed file: the user file in `$XDG_CONFIG_HOME/melian/` (else `~/.config/melian/`), and `melian.local.yaml` in the clone, which wins over the user file. They apply only to a range whose head is checked out.
- **What only the root may set.** `accept` lists the models that satisfy the tier. `unavailable` is `fail` or `derive`, default `derive`. `acceptOverridden` says whether a preference may leave that list. All three come only from the root `melian.yaml`, and setting one elsewhere is a configuration error. A route with no `accept` accepts its own model and fallbacks. One with `acceptOverridden: false` must name a model or an `accept`.
- **When a model has no credential.** Only a committed route is substituted. Accepted models with a credential come first. Then `derive` takes the same model from another provider, matched by catalogue name without the provider prefix or a qualifier in brackets. Otherwise it takes the model nearest in price on a log scale, with matching reasoning and a context at least the wanted model's or 200,000 tokens. "A route from a preference file or `--model` is never replaced."
- **When policy refuses.** A check refused by `unavailable: fail` or `acceptOverridden: false` never runs, and records `failed`. A lens moved to another tier stays under its committed tier's policy.

Why: A contributor without matching credentials saw doctor pass and every review fail.

Decided: not recorded; restored by step 26's audit, accepted 2026-11-08, [issue #238](https://github.com/melian-agent/melian/issues/238)

State: built, except clauses tied to milestone 3

Serves: [promise 10, 15](../promises.md).
