# STATIC-2. `static.enola` runs under the base's Enola policy, and SARIF decides

The check is off in the defaults and on in Melian's `fast` tier.

**What fails it.** A missing pin, a failure to fetch the tool, an unreadable artefact, a timeout, malformed SARIF, or any exit but 0 or 1. A valid SARIF report is the authority. Exit 1 with no unsuppressed results is clean, and the record says so.

**Whose policy.** Enola runs on two worktrees, one at the base and one at the head. Both run under the base's policy. Both have `providers: []`, history off, one repository, a temporary `HOME`, update checks off and no binary on `PATH`.

Core's `enolaPolicyFiles` and `enolaPolicyDirectories` are the one list of paths replaced with the base's copies. They are `enola.yaml`, `mcp-arch.yaml`, `enola-intent.yaml`, `.enola/suppressions.yaml`, and everything under `enola/constraints/` and `enola/recipes/`. Extend the list with each new pin, after asking the binary what it reads.

Packwerk's files are the exception. Enola reads the head's, and a change to one draws a policy notice ([CONFIG-1](2026-12-26-a-heads-change-to-an-analysers-configuration-draws-a-notice.md)).

Why: A head must not steer its own check. Two hand-kept lists both missed `enola/recipes/`, so a head could switch a rule off ([issue #529](https://github.com/melian-agent/melian/issues/529)).

Decided: not recorded; the single list builder (ratified)

Serves: [promise 13, 15, 19](../promises.md).
