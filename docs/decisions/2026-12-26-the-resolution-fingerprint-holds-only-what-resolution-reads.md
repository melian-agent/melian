# STORAGE-9. The resolution fingerprint holds only what resolution reads

A fingerprint is a hash that says which policy decided a verdict. Melian refuses a dismissal of a stored review when the policy that decides findings has changed since. The fingerprint, prefixed `3:`, covers:

- every path's merged `resolution` table, and each file's own layer;
- `ruleAliases`;
- each lens's declared resolution, after `extends`;
- for each lens report, the resolution it declares, with that lens's name and scope.

Lens versions, budgets, routes, tiers, bodies and bands stay out.

**An older fingerprint.** A stored `2:` value must equal `versionTwo`, the same policy hashed by version 2's recipe. That holds only for a policy from a commit named by its full object ID. It is for a dismissal on this host. A stored round is held to version 3 alone, so an older one reads as not reviewed. Every other stored value must equal the version 3 fingerprint. One that does not, or no value at all, refuses a dismissal until the change is reviewed again. A later version keeps only the recipe before it.

Why: A removed budget override made `melian dismiss` refuse five findings. The first recipe broke fixtures on every lens edit ([PR #195](https://github.com/melian-agent/melian/pull/195)). Skipping old comparisons let a moved branch decide a dismissal.

Decided: base rule not recorded; maintainer 2026-10-24 (the first fingerprint retired) and 2026-11-17 ([PR #525](https://github.com/melian-agent/melian/pull/525), version 2 compared by its own recipe)

Serves: [promise 4, 14, 15](../promises.md).
