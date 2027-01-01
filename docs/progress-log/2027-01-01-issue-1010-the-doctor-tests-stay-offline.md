# The doctor tests stay off the network

[Issue #1010](https://github.com/melian-agent/melian/issues/1010), two small things [the parity check](https://github.com/melian-agent/melian/issues/1007#issuecomment-8270727324) found open on `main`. Neither changes what Melian does.

**The tests of `melian doctor` asked GitHub 147 times a run.** Their fixture stubbed what doctor asks the record store, but not `size()`, which [pull request #992](https://github.com/melian-agent/melian/pull/992) added. Doctor only warns of a fetch that fails, so every test passed all the same. `doctor.test.ts` now stubs `size()` too. It also fails any test in which the store fetches, and names the address.

With that guard alone, 128 of its 132 tests failed. With the stub, all 192 tests of the seven doctor files pass in a network namespace that has no network. `doctor-preferences.test.ts` needed no stub: its repository has no `origin`, so doctor opens no store there. The one it had did nothing, and is gone.

**The decision on publishing names one more case it gives up:** a head that someone without write permission pushed.
