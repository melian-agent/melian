# An unrelated commit on the base branch no longer runs every lens again

A lens run's key leaves out the commit its standards were read from, by [the decision](../decisions/2026-12-26-the-standards-commit-stays-out-of-a-lens-key.md). Two tests hold it: an unrelated commit on `main` asks no lens again, and one that changes `AGENTS.md` asks them all.
