# The full round of reading no .gitattributes

For [pull request #938](https://github.com/melian-agent/melian/pull/938). The workflow's full round at 923e7e09b, with `main` in, left three findings. The conventions lens stopped short at its token budget.

- c4cf82a4cf3a9c13, blocking: the policy notice on `biome.json`. The maintainer read these lines on 2026-12-26, and they have not changed since.
- 4657268706796ce4: a person's own attributes still reached a tool's checkout, so the key of Enola's saved graph did not say all that decides it. The static checks' git now reads no `core.attributesFile`. `.git/info/attributes` still applies, since git has no option to turn it off. The decision names that limit, which was so before.
  The round on this fix, 923e7e09b...a39237b75, left three advisories. 948a51ce8b258d20 and 03d6c69318404e7c: git also reads the machine's own attributes file, which the static checks' git now skips. 553d217f28713be2: the decision said that every clone on a machine shares a saved graph. Each clone keeps its own, and the decision says so now.
- 0c6b44f18ad2a600: no test held the length of Enola's base. One does now, and fails with the old pattern put back.

The tests of the first fix failed before it: the checkout had line ends git does not store, and git ran with the machine's file on. Stryker makes no mutant of these lines. Each was broken by hand, and fails its test.

The round on the second fix, a39237b75...d0efb51ed, left four advisories on one new test. 3825e5c7cc712479, 444d6568c324cd4f and 975bd5e9ead51d21: it checks out a worktree under the default five seconds. It has a minute now. a431d7ba06eb190a: it could miss a git call that lacked the setting, where that call was the first or the last. It cannot now.

On 2026-12-27, his time, in the coordinator's session, the maintainer ruled "git 2.41" and read 4657268706796ce4 as the limit the decision names. [The coordinator recorded both](https://github.com/melian-agent/melian/pull/938). The ruling amends the decision of 2026-11-17, which kept the floor at 2.40, and answers b8d1e280b4b9668e.
