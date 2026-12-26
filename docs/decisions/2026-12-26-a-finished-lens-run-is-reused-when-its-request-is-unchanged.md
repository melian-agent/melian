# LENS-30. A finished lens run is reused when its request is unchanged

Reuse goes by the lens's request key ([STORAGE-6](2026-12-26-a-lens-runs-key-is-what-ran-and-caller-context-stays-out.md)), one lens at a time. A new lens task copies each lens whose earlier run finished whole (`lensCopies`):

- on a model the policy accepts;
- with no budget reached;
- with every dependency it asked for read, or refused for a reason in the head itself;
- with any deeper run it moved to finished the same way.

It copies only from a completed task that was shown the same callers.

A probing run is reused the same way, and only when every probe it attempted has a conclusive stored result (`probesConclusive`). The copy keeps the probe evidence.

The key leaves out the installed dependencies of the code under test, the contents of `probe.read`, whether the filesystem ignores letter case, the OS release and the locale.

Why: One task held every lens, so a one-line edit to one lens repaid a $30.16 round ([PR #436](https://github.com/melian-agent/melian/pull/436)).

Decided: maintainer 2026-11-16 (cs), [issue #514](https://github.com/melian-agent/melian/issues/514): "Whether probing or not, a lens with the same running parameters (including the fact that it is a probing lens) on the same code, should not be run again."; 2026-11-14 and 2026-11-15 (what joins the request); the callers match coordinator; rest builder

Serves: [promise 7](../promises.md).
