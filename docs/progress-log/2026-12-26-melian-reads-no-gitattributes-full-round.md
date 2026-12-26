# The full round of reading no .gitattributes

For [pull request #938](https://github.com/melian-agent/melian/pull/938). The workflow's full round at 923e7e09b, with `main` in, left three findings. The conventions lens stopped short at its token budget.

- c4cf82a4cf3a9c13, blocking: the policy notice on `biome.json`. The maintainer read these lines on 2026-12-26, and they have not changed since.
- 4657268706796ce4: a person's own attributes still reached a tool's checkout, so the key of Enola's saved graph did not say all that decides it. The static checks' git now reads no `core.attributesFile`. `.git/info/attributes` still applies, since git has no option to turn it off. The decision names that limit, which was so before.
- 0c6b44f18ad2a600: no test held the length of Enola's base. One does now, and fails with the old pattern put back.

The test of the first fix failed before it: the checkout had line ends git does not store. Stryker makes no mutant of either line. Each was broken by hand, and fails its test.
