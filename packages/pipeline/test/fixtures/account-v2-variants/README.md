# Accounts main wrote for a lens with a folder variant

`recorded.json` holds the records two range reviews exported, written by main at `f53409718` with fake models. In each, the correctness lens has a variant for `services/pay/`. In `refused`, the plan refuses one variant and the other runs. In `triaged`, triage skips one variant and the other runs. Each account is version 2, and fills the variant that did not run beside the lens record of the one that did. No record was assembled by hand.

Their verdicts do not matter here: the test asks only whether today's reader stands each round.

To reproduce, extract `git archive f53409718` to an isolated source directory, install that tree's locked dependencies, and copy `capture.mjs` to its root. Run Node 24 with `--conditions=@melian-agent/source`, followed by the script path, an absolute output directory and the commit.
