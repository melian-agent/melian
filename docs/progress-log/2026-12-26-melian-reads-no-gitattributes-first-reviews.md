# The first reviews of reading no .gitattributes

For [pull request #938](https://github.com/melian-agent/melian/pull/938). Two reviews ran on its first head, 2cffc2158: a round from its own build and the review of record. The workflow round refuses a stacked pull request, so it runs once [pull request #931](https://github.com/melian-agent/melian/pull/931) is on `main`. Codex's adversarial review did not run. The maintainer ruled on 2026-12-25, in the coordinator's session, "Codex waived for all", until its usage limit lifts.

- R1, 885623ccf6b7cd50 and 191d44c0082ad521: Enola's saved graph was found by a key that did not say how the tree was checked out, so a graph an older build made was still used. `GraphSnapshot.key` holds a fixed word for it now.
- 976fc9aa7147c9e5, cf4771be206ee2e5 and R6: a commit that is no full ID gave git the option `undefined`, which it reads as a ref. `withoutAttributes` throws.
- 05ba05a55b25b638 and 59e3e7e0537f0887: whether git before 2.43 passes the option to a checkout. git 2.41.0 and 2.42.0 do, by a run of each. git 2.40.1 does not know the option, so the least version is now 2.41.
- R2: a reviewer's `core.autocrlf` changed line ends in a checkout. The static checks' git pins it off.
- R3 and 73cde4363f3ad05c: the Biome rules missed forms of the commands they name. They report more, their tests cover each, and their headers name what they cannot see.
- R4: the decision's advice widened a lens with paths of its own. Corrected.
- R5 and c91903bc246a4e9c: one test no longer proved anything and is gone, and one failed before the guard it names. It reaches the guard now.
- The other advisories: comments and guidelines still described the old rule. Corrected.
- c4cf82a4cf3a9c13: the policy notice on `biome.json`. The maintainer read it on 2026-12-26, as the pull request records.

Fourteen tests failed before these fixes.

[2026-12-26-melian-reads-no-gitattributes-first-reviews-mutants.json](2026-12-26-melian-reads-no-gitattributes-first-reviews-mutants.json) holds the one generated mutant of `graph.ts`. It survived at first, since no test held that each part of the key counts. One does now, and kills it. Stryker makes none of `git.ts` and `static.ts`, which send signals. So I broke each new line there by hand, eight ways in all with the graph's fixed word, and each fails a test.
