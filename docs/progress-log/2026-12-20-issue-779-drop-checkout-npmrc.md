# Issue #779: the Linux workspace stops reading the checkout's npm configuration

[Pull request #802](https://github.com/melian-agent/melian/pull/802), for [issue #779](https://github.com/melian-agent/melian/issues/779), had npm's configuration loader read the checkout's `.npmrc` on the host, so Melian could deny the user and global files it moves. [The round at e7df130](https://github.com/melian-agent/melian/actions/runs/50539289672) found two more routes through that reading, as two rounds before it had: a project `prefix`, or a `userconfig` the checkout names, made the loader expand Melian's environment into a denied path (01876cb802f6dfa0, 6163f07a02386cd7, 989ffe23a9a1cd4e), and a link to `/proc/self/pagemap` made it read without end (9abf96245e47e070, ed108aa990fac273). The maintainer answered "802 drop checkout npmrc" on 2026-12-20.

- The loader reads only the empty project Melian makes, as it did before cd71bae. The step-by-step loader, its file checks and its `${` refusal are gone, and so are their tests and the types they needed.
- The refusal when the loader throws stays a fixed sentence, since a message can quote a path it expanded from the host's own configuration.
- The list additions of the previous pass, the device check in opened directories, and f845a1a, which keys the kept prepare result by `sandbox-workspace.ts` too, stay.
- The decision names the one limit: a checkout's `.npmrc` can point npm run in the copy at a configuration file outside the home directory, which stays readable there by the ruling of 2026-12-15. The symbolic-link limit and [issue #856](https://github.com/melian-agent/melian/issues/856) stand from e7df130.
- 529dbabe58a5fb5b: `codeVersion("workspace")` now reaches `sandbox-workspace.ts`. Its test failed before the fix, with `expected [ …(115) ] to include 'packages/pipeline/src/sandbox-workspa…'`, and passed after; emptying the new entry fails it again.
- The new test, that a checkout's `.npmrc` moves no denied path, failed at f845a1a with `expected [ …(60) ] to not include '…/company/user'` and passes now.
- 2e8499ce20d38f78 asked for a test of the walk this pass removes, so it no longer applies.

Mutants of `npmFiles` as it now stands, lines 290 to 320, are in the inventory beside this entry: 27 in all, 22 killed by a named test run alone after it passed unmutated, and 5 equivalent, each with its reason.
