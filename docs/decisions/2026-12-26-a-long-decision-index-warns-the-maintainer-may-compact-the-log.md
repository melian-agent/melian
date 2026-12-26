# LENS-11. A long decision index warns; the maintainer may compact the log

`DecisionFiles.render()` builds the index of decisions whole, always from the base. Past 64 KiB of rendered UTF-8, `DecisionFiles.warning()` prints a warning on standard error, in `--json`'s `warnings` and in `melian doctor`. It recommends folding amendments together and deleting superseded decisions. It is never a finding, and never changes a verdict or an exit code.

"A maintainer may compact the decision log in a pull request of its own that does nothing else", after warning anyone with open work. The progress log is never compacted. No remaining file may name a deleted one, and the index must build. A test in the gate checks both.

Why: At 49,034 bytes for 316 decisions, the index would have hit the old refusal in about 3.5 weeks.

Decided: maintainer, 2026-11-14 (cs): "Remove the limit, warn the user when context gets too long, recommend they compact their decision log."; he agreed the 64 KiB threshold and ruled the compaction exception

Serves: [promise 1](../promises.md).
