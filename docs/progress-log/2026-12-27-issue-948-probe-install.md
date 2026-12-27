# Tests that reuse a review work inside a probe

Built for [issue #948](https://github.com/melian-agent/melian/issues/948), by [the decision](../decisions/2026-12-27-a-fake-model-takes-melians-install-as-identified.md). It serves [promise 3](../promises.md), "Melian is quiet. It raises what the change caused."

- `createFakeModels` has its process take Melian's install as identified. Only tests call it, so the key of every review Melian ships fails closed as before.
- The first design switched on loading the testing module. The `melian` command loads it in every review, so that would have opened the key for all of them. A test caught it before a push.
- The first reviews found that the live evals and the command's scripted mode reached the switch too, and that no test held a real review out. Code that ships now makes its fakes with `createScriptedModels`, and a test fails if it calls the other.
- Measured in the real sandbox, before that change, over the 39 files that need an identified install: 675 tests failed on `main`, and 446 with the fix. `review-crash.test.ts` went from 10 to none and `recorded-round.test.ts` from 77 to none. `workspace.test.ts`, with 10, makes a fake model since then. The rest have other causes.
- [The mutation proof](2026-12-27-issue-948-probe-install-mutants.json): 9 mutants, each run at `d27127128`, all killed by tests that start a real process on a linked install.
