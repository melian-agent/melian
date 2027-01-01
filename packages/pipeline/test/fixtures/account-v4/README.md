# An account main wrote before an account named its policy commit

`recorded.json` holds the records one range review exported, written by main at `2bf96ecc6` with fake models. Its account is version 4, and names no `policy`. No record was assembled by hand.

Its verdict does not matter here: the test asks only how today's reader treats the account.

`capture.mjs` is `../account-v2/capture.mjs`. To reproduce, make a worktree of `2bf96ecc6` with its locked dependencies and copy `capture.mjs` to its root. Run Node with `--conditions=@melian-agent/source`, followed by the script path, an absolute output directory and the commit.
