# The full round of reading no .gitattributes

For [pull request #938](https://github.com/melian-agent/melian/pull/938). The workflow's full round at 923e7e09b, with `main` in, left three findings. The conventions lens stopped short at its token budget.

- c4cf82a4cf3a9c13, blocking: the policy notice on `biome.json`. The maintainer read these lines on 2026-12-26, and they have not changed since.
- 4657268706796ce4: a person's own attributes still reached a tool's checkout, so the key of Enola's saved graph did not say all that decides it. The static checks' git now reads no `core.attributesFile`. `.git/info/attributes` still applies, since git has no option to turn it off. The decision names that limit, which was so before.
  The round on this fix, 923e7e09b...a39237b75, left three advisories. 948a51ce8b258d20 and 03d6c69318404e7c: git also reads the machine's own attributes file, which the static checks' git now skips. 553d217f28713be2: the decision said that every clone on a machine shares a saved graph. Each clone keeps its own, and the decision says so now.
- 0c6b44f18ad2a600: no test held the length of Enola's base. One does now, and fails with the old pattern put back.

The tests of the first fix failed before it: the checkout had line ends git does not store, and git ran with the machine's file on. Stryker makes no mutant of these lines. Each was broken by hand, and fails its test.
