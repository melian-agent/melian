# Pull request #670: three findings from the host round on 7393bad5a

The coordinator's host round on [pull request #670](https://github.com/melian-agent/melian/pull/670#issuecomment-7264012846) raised three acknowledge findings, and the coordinator directed a fix for each.

- `6a8844f543650595`: with the "stopped short" note on a status, an inherited dismissal's root could leave no room, and the description read "inherited from  and 1 more", naming no root. `reviewStatus` in `packages/core/src/adjudication.ts` now drops the roots clause when none fits: "0 findings, 1 dismissed, 1 inherited; 1 lens stopped short".
- `d036104fb3187240`: a round rebuilt from shared records restored `capped` only for a lens check that ran. When the plan failed a capped lens for the model it finished on, the review kept `capped` and the rebuilt verdict lost it. `packages/pipeline/src/recorded-round.ts` now restores it for a failed check too, still only from a done outcome.
- `2fad96212d80f630`: the pipeline guideline's paragraph on a level that probes ended by saying unanswered attacks "end the lens", against its own earlier sentence. It now says `openAttacks` judges them.

## Tests first

`adjudication.test.ts`'s "names an inherited dismissal's root only while it fits beside the note, and drops the clause past that" tests at the bound, a 29-character root, and one past it. On `7393bad5a` the bound passed and the case past it read "inherited from  and 1 more". `recorded-round.test.ts`'s "decides as the review did when a lens that ran out of findings budget finished on a model the plan refuses" failed on `7393bad5a`: the rebuilt verdict lacked `capped: 1`. Both pass after their fixes.

## Mutants

`melian mutants list 7393bad5a...HEAD`, with `--claims-in` for both changed source files, listed 17 mutants that owe claims. The inventory is [2026-11-30-pr-670-host-round-fixes-mutants.json](2026-11-30-pr-670-host-round-fixes-mutants.json). A scratch runner applied each one and ran its named test alone, which passed on the unmutated head first. 16 were killed. One survived: forcing `outcome.status === "done"` to true gave a failed lens with no done outcome a `capped` key, set to `undefined`, which `toEqual` ignores. The new test "reads back no findings budget on a lens whose run failed before it finished" kills it.
