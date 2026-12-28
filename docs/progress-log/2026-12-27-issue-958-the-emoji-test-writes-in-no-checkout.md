# The emoji test writes nothing into the checkout

[Issue #958](https://github.com/melian-agent/melian/issues/958). `scripts/literal-emoji.test.mjs` wrote four files into the checkout to lint them. A test that scans every source file could list one and open it after it had gone, as one did in CI on [pull request #951](https://github.com/melian-agent/melian/pull/951).

- Each file is now linted in a scratch directory that holds a copy of `biome.json`, the `biome` folder and `.gitignore`.
- Before, a loop of that scan beside the test found a file gone 7 times in 878 scans. After, none in 896.
- The test still fails when `biome.json` keeps the rule, or Biome, from one of the four files.
