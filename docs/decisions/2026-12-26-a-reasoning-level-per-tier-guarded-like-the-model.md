# CONFIG-13. A reasoning level per tier, guarded like the model

`models.<tier>.thinking` sets how hard a tier's model reasons. It is optional and takes pi-ai's `ModelThinkingLevel`. Only the root commits a level. Nested policy refuses one, and preferences override it as they do a route. Unset is not the same as off.

`acceptOverridden: false` also refuses a preference that changes a committed level, before any model runs. Where overrides are accepted, the record of the run names the level used, the committed level and the file the change came from. The level joins the lens, verifier, triage and walkthrough keys.

Why: Comparing models also compared their uncontrolled defaults.

Decided: not recorded (step 33)

Serves: [promise 10, 14](../promises.md).
