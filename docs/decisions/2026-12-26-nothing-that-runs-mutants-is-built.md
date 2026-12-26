# STATIC-11. Nothing that runs mutants is built

These are not built: `melian mutants verify`, `melian mutants verdict`, the sharded Actions job, `melian/mutants`, `.melian/mutants/answers.yaml`, the signed cache of kills, the end check and the per-claim verifier. The tool is `list`, `sample` and `--claims-in`. The question reopens only if a trust or durability defect reaches `main` that a mutant run would have caught. The unfinished work is on `archive/mutants-verify-240`.

The coordinator may accept an equivalent mutant with a written reason ([PROCESS-20](2026-12-26-what-the-coordinator-may-do-for-the-maintainer.md)). The `tests` lens reads the list with `list_mutants` and runs no mutant (built, [issue #241](https://github.com/melian-agent/melian/issues/241)).

Why: Once the proof was narrowed, the tool would automate what a handful of files owe, for 5,000 to 6,000 lines.

Decided: maintainer 2026-11-14 (cs): "so the mutant tool reduces to: listing mutants and the ability to filter them to a specific subset of code"

State: decided, not built on purpose

Serves: [promise 24](../promises.md).
