# Issue #843: a test for each choice that picks a stored round's tier

[Issue #843](https://github.com/melian-agent/melian/issues/843) listed four choices in `ReviewSource.tierAccount()`, in `packages/cli/src/commands.ts`, that no test decided. Each could be swapped for its nearest alternative with every test still passing. The method builds the tier account that `melian findings --records` and `melian records relay` hold a stored round to. This adds one test for each choice. No source changed.

| Swap at `commands.ts` | Test that now fails |
| --- | --- |
| 745: configuration from the working tree, not `source` | `compare.test.ts`, "decides a pull request's round from its records under the policy its base commits" |
| 747: lenses from the working tree, not `source` | `compare.test.ts`, "decides a pull request's round from its records under the lenses its base commits" |
| 747: lenses loaded for no paths | `tier-account-source.test.ts`, "loads the lenses of the folders the change reaches, so a folder's own lens is known" |
| 748: floor `skip`, not `quick` | `tier-account-source.test.ts`, "allows no lens a triage skip when no floor of skip allows it" |

The two `compare.test.ts` tests run a whole review of a pull request, write its records to a store, change the checked-out head's working tree, and read the round back from the store. The first test's working tree runs pull requests at a tier of one check. The second's narrows the correctness lens to paths the change does not touch. Under either swap, the records lose the blocking correctness finding that the host's verdict holds. The round on [pull request #827](https://github.com/melian-agent/melian/pull/827) suggested where these tests go.

The other two tests call `tierAccount()` directly. An honest review never records a triage skip that no floor allows, so only a direct call can hand the account one. The paths test's base defines a lens in `src/pay/`, where the change is. Loaded for no paths, the account knows no such lens and fills a failed record for it. The floor test gives the account a triage answer of skip for correctness, whose band sets no floor. Under the floor `skip`, the account allows that skip.

Each test, run alone with its anchored name, collected one test, passed unmutated, and failed with its swap applied, on its assertion.
