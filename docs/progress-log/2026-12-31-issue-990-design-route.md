# The design lens runs on GPT-6.1 Sol

For [issue #990](https://github.com/melian-agent/melian/issues/990), its second part, as [the decision](../decisions/2026-12-31-the-design-lens-moves-to-sol-6-1.md) sets out.

- `lenses.design.route` in `melian.yaml` and the two lines of `AGENTS.md` on Codex's review name the new model. The test of Melian's own routes failed first.
- **Before,** a design review asked a model that is gone, then ran on Opus, or failed before [pull request #993](https://github.com/melian-agent/melian/pull/993). **After,** it runs on GPT-6.1 Sol.
- I computed the digests of the 41 files of [pull request #985](https://github.com/melian-agent/melian/pull/985) under each route: 40 of 329 reads change, all of them the design lens's. Adding one model to the `accept` list of `light`, `medium` or the verifier changes all 329.
- No changed file guards trust or durability.
- The review of record found that `docs/design.md` still named the old model in a second place, as "Sol 5.6". A search for the model's ID alone had missed it.
