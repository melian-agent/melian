# The fix round of reading no .gitattributes

For [pull request #938](https://github.com/melian-agent/melian/pull/938). A round on its first fixes, 2cffc2158...c7fad6e9f, did not block and left nothing to acknowledge. 2c7d10de2 then merged `main`.

- b2c84e2637c2e55b, 06650a10fff914b8 and 0a71b99de86269ba: a commit that is no full ID gave a plain error in a search and two checkouts, not the one each promises. `isCommitId` in `packages/core/src/git.ts` is now the one check, and the rename lookup uses it too.
- 369208d537e429a2 and ed82391d712f17cf: the decision's advice on a lens with narrower paths contradicted itself. It gives an example now.
- e309dad37334d22f: no test held the least git version `melian doctor` names. One does now.
- b8d1e280b4b9668e: an earlier decision keeps raising the least git version for a ruling. The coordinator has asked the maintainer.
- 56f4aed66c75e261: a person's own attributes, in their git configuration, still apply. The decision says so and means it.
- 8e86fa030ed31160: the graph key's test lists the key's parts by hand. Left: the key's schema refuses a part it does not know.

Linux CI failed one test at the merge. `coverage-reader-dismissals.test.ts`, which came in with `main`, made a file binary by a mark. It is now binary by its content.

[2026-12-26-melian-reads-no-gitattributes-fix-round-mutants.json](2026-12-26-melian-reads-no-gitattributes-fix-round-mutants.json) covers 2c7d10de2 to this pass with claims in `changeset.ts`, `revision.ts` and `enola-static.ts`: 15 mutants, all killed, each run alone against its named test. I broke the check in `git.ts` three ways by hand, and its use in `static.ts` once, and each fails a test.
