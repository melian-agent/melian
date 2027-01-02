# `npm run pack` makes the one package a release will publish

The first of two pull requests for [issue #1031](https://github.com/melian-agent/melian/issues/1031). It publishes nothing. The [decision](../decisions/2027-01-02-one-published-package.md) says why.

- **Before,** `npm run pack` wrote eight files, and a person installed six together. **After,** it writes `melian-<version>.tgz`, 9.4 MB, and installing that gives the command.
- `packages/cli` is now named `melian`. Its folder stays.
- `scripts/one-package.mjs` was `scripts/carry-sandbox-runtime.mjs`. It now puts the five inner packages in as well.
- `scripts/try-package.sh` holds what CI's publish step did, and adds two whole reviews with a stand-in for the model. The release workflow will run it too.
- Tried by hand on the real package: npm and pnpm install it, and its audit passes at high. The second review took 1.4 s where the first took 3.0 s, its checks reused. Yarn 1 and Yarn 4 do not install it, as the decision says.
- [Your first review](../first-review.md) still asked for Node 24, which Melian refuses since [pull request #1039](https://github.com/melian-agent/melian/pull/1039). It now asks for 26.13.
