# Lens records main wrote before a lens's check named what its prober never reached

`recorded.json` holds the records one range review exported, written by main at `90c90a143` with fake models. Its lens records are version 1, whose check has no `unreached`, beside a version 2 account. No record was assembled by hand.

Its verdict does not matter here: the test asks only how today's reader treats the lens records.

To reproduce, extract `git archive 90c90a143` to an isolated source directory, install that tree's locked dependencies, and copy `capture.mjs` to its root. Run Node 24 with `--conditions=@melian-agent/source`, followed by the script path, an absolute output directory and the commit.
