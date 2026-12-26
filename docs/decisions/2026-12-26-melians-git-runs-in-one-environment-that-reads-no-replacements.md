# TRUST-10. Melian's git runs in one environment that reads no replacements

`git replace` lets a clone show one object's content under another object's ID. So every git call that reads objects by ID sets `GIT_NO_REPLACE_OBJECTS=1`. It also appends `core.useReplaceRefs=false` last to `GIT_CONFIG_PARAMETERS`, through core's `withoutReplacements`. The static checks' shell passes `-c core.useReplaceRefs=false`.

The CLI's git runs in core's `gitEnvironment`. That drops every variable `git rev-parse --local-env-vars` names, the `GIT_CONFIG_COUNT` entries and `GIT_CONFIG_PARAMETERS`, and turns optional locks off.

Four other ways to change what git reads are not fixed: grafts, shallow files, alternates and the commit-graph. Each needs a ruling of its own.

Why: A replacement could make a dismissal decide under a looser `melian.yaml` behind the same commit ID.

Decided: maintainer 2026-11-17 (cs), [PR #525](https://github.com/melian-agent/melian/pull/525) (no replacements); coordinator directed the `useReplaceRefs` fix 2026-11-17; maintainer 2026-11-18, relayed 2026-11-20, [issue #539](https://github.com/melian-agent/melian/issues/539) (CLI environment)

Serves: [promise 15](../promises.md).
