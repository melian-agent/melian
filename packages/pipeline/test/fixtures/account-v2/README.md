# An account main wrote before a filled skip named its cause

`recorded.json` holds the records one range review exported, written by main at `f95fd6e5a` with fake models. Its account is version 2: a filled entry for a skipped check names no cause. No record was assembled by hand.

Its verdict does not matter here: the test asks only how today's reader treats the account.

To reproduce, extract `git archive f95fd6e5a` to an isolated source directory, install that tree's locked dependencies, and copy `capture.mjs` to its root. Run Node 24 with `--conditions=@melian-agent/source`, followed by the script path, an absolute output directory and the commit.
