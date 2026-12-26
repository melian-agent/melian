# FINDING-4. Cause comes from location alone

A lens's finding carries a failure scenario and evidence. Each piece of evidence is `{ file, line, endLine, role, revision }`. The role is `cause` or `context`. Neither the scenario nor the evidence is part of the ID.

Melian's code decides the cause, in `Revision.classifyCause`:

- A finding on a line the change added or edited, or in an added file, is `introduced`.
- Any other is `affected` only when a `cause` location overlaps a changed line, a deleted line at the base, or any line of a file the change renamed without editing. That last case never applies when the finding's own file only moved.
- Everything else is `pre-existing`. `context` never promotes.

The verifier cannot propose a cause. `report_verdict` refuses one. A dismissal through a round on the host answers an old defect that the change touched.

Why: A `git mv` must not make old defects block. Letting the verifier move findings cost five reviews on [PR #116](https://github.com/melian-agent/melian/pull/116).

Decided: maintainer for re-scoping retired (2026-11-08, builder's session, [issue #228](https://github.com/melian-agent/melian/issues/228)); evidence shape not recorded

Serves: [promise 3, 14](../promises.md).
