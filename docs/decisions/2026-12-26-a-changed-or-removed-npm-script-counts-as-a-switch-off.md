# CONFIG-2. A changed or removed npm script the base had counts as a switch-off

A switch-off is a line in a policy notice that says the head turned something off. `switchOffs` in `packages/core/src/analyser.ts` names every npm script that the base's root or workspace `package.json` had and the head changes or removes. A script that only the head has, a `pre` or `post` script included, names nothing. When a record is trimmed to fit, the headline names the kinds of switch-off, never the script names.

This decides only what the notice says. A changed `package.json` at the root or in a workspace already blocks at `analyserSeverity`.

A script changed in a `package.json` outside them is to draw a notice that asks for a read and does not block (decided, not built, [issue #600](https://github.com/melian-agent/melian/issues/600)).

Why: CI runs the head's `npm run check`, so `"check": "true"` turned the gate green with no sign.

Decided: builder 2026-11-20, [issue #589](https://github.com/melian-agent/melian/issues/589) (ratified); trimmed headline coordinator (ratified); a script outside the workspaces maintainer 2026-12-26 (cs), "600 ask for a read"

State: built, except for a `package.json` outside the root and the workspaces, which draws no notice today

Serves: [promise 2, 15](../promises.md).
