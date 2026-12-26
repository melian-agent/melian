# FINDING-2. Resolution: the nearest `melian.yaml` that speaks decides, then caps, then floors

Resolution is what a finding asks for: `silent`, `advisory`, `acknowledge` or `block`. Only adjudication writes it. A pull request is judged by the base's keys.

**Where it comes from.** `resolution` in `melian.yaml` holds a table by severity, a `preExisting` cap, and `checks.<lens.x|static.x|guardrails>` entries, each with `rules` and a `ceiling`. A lens may declare a default in `LENS.md`.

The nearest file that maps the severity, or that sets a ceiling on the rule or check, decides the finding whole. Within it, a rule beats a check, and a check beats the table. The built-in table fills gaps. If no file speaks, the lens's default applies. In a range whose head is checked out, the person's own preference files ([CONFIG-8](2026-12-26-routes-and-their-policy-come-from-the-committed-root.md)) come first, before any committed file. A pull request never reads them. The result is the lesser of what is required and the ceiling.

**Caps.**

- A pre-existing finding is capped at `preExisting`, default `advisory`. `block` is refused there. `preExisting` merges key by key, nearest file first, and a file that sets only it has not spoken about any finding. A pre-existing finding is raised once.
- An `affected` finding with no proof, and a report no verifier was owed, are capped at `advisory`.

**Floors.**

- A policy notice on `melian.yaml` or on resolution keys, and `melian/injection-attempt`, never fall below `acknowledge`. While a report of planted text is unanswered, no earlier or later review counts as coverage ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)). It is also to hold the review's own verdict (decided, not built, [issue #915](https://github.com/melian-agent/melian/issues/915)).
- "Pre-existing, important" never falls below `advisory`.
- [FINDING-8](2026-12-26-the-trust-floor.md) has the trust floor.

**Several reports of one finding.** A sighting is one report of a finding by one lens or check. Each resolves under its own check and rule, at the severity it reported less any lowering its verifier recorded. A refuted sighting is left out while another stands. The caps read the merged finding's cause, and the strictest result wins.

Why: One table served every check, and a P3 report merged with a P1 that had a ceiling blocked at P1.

Decided: contract coordinator ([PR #142](https://github.com/melian-agent/melian/pull/142)); `preExisting` merging and the per-sighting merged cause maintainer ([issue #230](https://github.com/melian-agent/melian/issues/230)), dates and places not recorded

Serves: [promise 3, 14, 15, 16](../promises.md).
