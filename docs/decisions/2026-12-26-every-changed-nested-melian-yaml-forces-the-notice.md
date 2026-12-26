# CONFIG-4. Every changed nested melian.yaml and lens file forces the notice

Two kinds of changed file draw a policy notice whatever the parent folder's switch says, at `acknowledge` or stricter:

- every `melian.yaml` below the root;
- every `LENS.md` in `.melian/lenses/<name>/` or `.agents/lenses/<name>/`, at any depth. `LENS.golden.md` does not count.

`melian.yaml`, `AGENTS.md` and `CLAUDE.md` count in any letter case.

**What counts as changed.** Melian compares the identity git gives the file on each side: its content hash, `symlink:<blob>` for a link, or nothing for a missing side. A change to the executable bit alone does not count. The notice's trigger hashes both sides, so a change on either reopens a dismissal. A Packwerk path behind a link hashes both trees as well ([CONFIG-1](2026-12-26-a-heads-change-to-an-analysers-configuration-draws-a-notice.md)).

**A change to what findings require.** The change may alter what a `melian.yaml` says findings require, or the default a lens declares, or either side may be unreadable. Then the notice takes the stricter of two results, the `resolution` table's and its own class's, and after that the `acknowledge` floor.

Accepted risk: analyser and standards files (`biome.json`, `AGENTS.md`, `.melian/standards/`) stay under the parent's switch.

Why: A nested policy could disable a lens under a parent that switched notices off.

Decided: maintainer 2026-12-26 (cs), that any change to a nested `melian.yaml` draws the notice, whichever key it touches. The form of the rule coordinator ([PR #147](https://github.com/melian-agent/melian/pull/147)), after an attacking review; it replaced a key-based direction the maintainer agreed on 2026-10-16

Serves: [promise 4, 15](../promises.md).
