# Records main wrote before a verification outcome named the claims its verifier was sent

`recorded.json` holds the records one range review exported, written by main at `dcf0c3573` with fake models, the merge of [pull request #798](https://github.com/melian-agent/melian/pull/798). The contracts and correctness lenses each report the same line, so the verifier is sent one candidate holding both claims, and it confirms both. Its verification payload is version 4: the one outcome names the contracts report alone, and no members. No record was assembled by hand.

`capture.mjs` is `../records-v3-main/capture.mjs` with both lenses reporting, a verifier that answers each ask, the worktree as the policy source, and its own dates. To reproduce, make a worktree of `dcf0c3573` with its locked dependencies and copy `capture.mjs` to its root. Run Node 24 with `--conditions=@melian-agent/source`, followed by the script path, an absolute output directory and the commit.
