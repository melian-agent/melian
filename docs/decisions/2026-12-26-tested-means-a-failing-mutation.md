# STATIC-8. Tested means a failing mutation; the hand proof is owed only for trust and durability code

This is about building Melian. A mutant is a copy of the code with one small deliberate break. A guard, branch, bound or early return counts as tested only when a test fails with it inverted or removed.

An inventory lists every mutant of the changed lines, and a builder runs each claimed one by hand. It is owed only for changed code that guards one of these:

- trust: who or what Melian trusts, what a verdict blocks, what runs with a credential or outside a sandbox, what a key matches;
- durability: what writes or migrates a stored shape, resumes after a crash, or publishes.

Every other change owes a failing test first, and a test for each new behaviour. The pull request's description lists its trust and durability files, or says there are none. The review of record checks the list, and a file left off is a P2 finding.

When the maintainer adjudicates, a lens's `untested-behaviour` finding on code a fix pass wrote is advisory, unless the code guards trust or durability. A review finding may be read as fixed without a run ([STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md)). That ends Melian's debt, never the builder's proof.

Why: [PR #68](https://github.com/melian-agent/melian/pull/68) and [PR #85](https://github.com/melian-agent/melian/pull/85) ran 17 and 15 rounds of test gaps. Later the proof took 19% of builder time and showed no defect.

Decided: the 2026-10-07 standard not recorded; maintainer 2026-10-24 (Stryker off the rounds) and 2026-11-14 (cs), "Lets narrow it."

State: built (process; AGENTS.md Validation)

Serves: none.
