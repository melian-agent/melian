# CONFIG-11. The verifier is its route's first credentialed model that is not the finder's own

The verifier is the model that judges what a lens reported. Its route keeps its own order: its entries, then `accept`, and only models with a credential. No model family is preferred. The model that made the finding moves last, and is never removed. Models are matched by catalogue name, through `sameModel`.

If the finder's own model could end up judging, the plan says so. It prints `ok` "by the maintainer's choice" when the committed verifier route accepts that model, else `warn`. Nothing blocks. A claim a planner made by reading is guarded against the planner's model. A claim backed by a probe is guarded against the prober's.

A root `melian.yaml` with no `models.verifier` borrows the heavy, medium and light tiers. An explicit verifier route with no credential fails the verifier check, and doctor warns.

A judgement applies only while the committed route accepts its model: by `accept`, or with none, by its model and fallbacks. A preference file never widens that ([STORAGE-29](2026-12-26-each-sighting-of-a-finding-is-closed-on-its-own.md)).

Why: A preference's verifier with no credential was silently swapped for a lens route. Measurements showed no gain from a verifier of another family.

Decided: maintainer 2026-12-12 (cs), "drop the family preference"; the own-model guard and notice, [issue #766](https://github.com/melian-agent/melian/issues/766), coordinator (ratified); explicit-route rules not recorded; which models a borrowed route accepts builder, accepted by the coordinator

Serves: [promise 10, 18](../promises.md).
