# A verification record main wrote before a claim stated its choice of severity

`recorded.json` holds the records one range review exported, written by main at `b8931fe7f` with fake models. The verifier confirms the one finding and lowers it from P2 to P3, so the verification payload is version 2 and holds a claim with a lowering and no `choice`. No record was assembled by hand.

`capture.mjs` is `../lens-payload-v2-main/`'s script, with the verifier scripted to confirm and lower. To reproduce, extract `git archive b8931fe7f` to an isolated source directory, install that tree's locked dependencies, and copy `capture.mjs` to its root. Run Node with `--conditions=@melian-agent/source`, followed by the script path, an absolute output directory and the commit. This one was recorded on Node 22.
