# TRUST-11. Policy reads match exact spelling and never enter submodules

When Melian reads policy from the working tree, it compares each part of the path with the name the directory actually lists, before it opens anything. A name that does not match exactly counts as absent. Neither name is changed to lower case or normalised first.

Reading is exact, but recognising a policy file is not. `.melian`, `.agents`, `lenses`, `LENS.md`, `melian.yaml` and the analysers' files count in any letter case. So a misspelt one still draws its policy notice, even when the read refuses it.

No read enters a submodule or an embedded repository. A directory with a `.git` entry reads as kind `other`, with nothing beneath it. If Melian cannot inspect a directory for any reason but a missing `.git`, it refuses.

Why: A filesystem that ignores case opened `LENſ.md` as `LENS.md`. A submodule at `.agents/lenses/correctness` could narrow a local review with no file in the diff.

Decided: not recorded ([PR #147](https://github.com/melian-agent/melian/pull/147))

Serves: [promise 15](../promises.md).
