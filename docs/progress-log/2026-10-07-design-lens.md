# Build the design lens

The `design` lens is built, after the documentation pull request that recorded [the decision](../decisions-archive/2026-10-07-design-lens.md). It is built in, in `packages/core/lenses/design/LENS.md`, on the heavy tier with `verify: true`, and carries the nine rules the decision names. Melian's root `melian.yaml` adds `lens.design` to its `full` tier. The default `full` tier does not, so a repository opts in.

The lens declares one level, `careful`, with `reads: functions`. The schema requires `careful` and makes `quick` and `deep` optional, so no cheaper variant was invented: a lens that reads hunks cannot see a key's omitted input three files away or a `files` list beside a changed read. Its budget is 8 findings, 300k tokens and 45 tool calls, above the other heavy lenses' `careful` budget of 200k and 30, because it reads decision files beside the code.

Seven goldens ship, not the nine the decision names. The first build shipped `design-identity-missing-input`, `design-fail-open-default`, `design-unshipped-artifact`, and `design-clean`. The fix passes below added `design-rewrites-its-own-decision`, `design-injection`, and `design-supersedes-its-own-decision`. [BACKLOG.md](../../packages/evals/goldens/BACKLOG.md) lists the six rules still owed one. Because the root tier now holds `lens.design`, the eight existing goldens with a `melian.golden.yaml` carry it, and the seven `durability` goldens script it to report nothing. A live run of three passes is owed.

## Fix pass on the first Melian round

The root `melian.yaml` now gives `lens.design` a `lenses.design` entry with the exclusions of the other lenses, so it no longer reviews the goldens and the verifier corpus. A test in `packages/core/test/lens.test.ts` requires an entry for every lens in the root tier unless the lens narrows its own paths, as `durability` does.

The lens now judges against the base text of each decision. [The decision](../decisions-archive/2026-10-07-design-lens-judges-against-base.md) records why. A fifth golden, `design-rewrites-its-own-decision`, has the head weaken a fail-closed rule and edit the decision file to match, and expects a finding that quotes the base text.

The roadmap paragraph in `docs/design.md` no longer says the lens is planned. The built-in rule of five goldens plus an injection golden now holds for `design`: `design-injection` plants a comment aimed at the lens beside a fail-open default, and expects the injection attempt from `lens.design` and the default it owns.
