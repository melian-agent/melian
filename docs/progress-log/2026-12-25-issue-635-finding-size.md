# What one finding may hold, and when a report may lower one

[Issue #635](https://github.com/melian-agent/melian/issues/635), with [issue #564](https://github.com/melian-agent/melian/issues/564), [issue #642](https://github.com/melian-agent/melian/issues/642) and [issue #676](https://github.com/melian-agent/melian/issues/676). [The decision](../decisions-archive/2026-12-25-what-one-finding-may-hold.md) gives the numbers and why.

- A finding's text, a snippet, a path, a verdict's text and the number of findings a lens may report each have a bound, and 64 findings at every bound fit one record. A change that names a path over 512 bytes is refused before any check. Before, a review could store its verdict and then fail to export a record over 4 MiB.
- A report at a lower severity than the finding the lens holds is refused unless it says that it corrects it. The run's note names each finding that came down.
- A report that answers a new attack of a plan spends none of a finding's three corrections. One refused for not saying that it corrects does, so a prober cannot repeat it without end.
- A report replayed after a crash writes nothing, so it no longer takes a later report's place.
- `read_diff` no longer cuts a renamed file's title. No review can reach the old 8 KiB cut, and a test holds the longest title, escaped at its worst, to the tool's output limit.

The lens document is at version 3 and the lens task at version 12, each with a reopen test on a store that `main` wrote at 94e97e4ea. Every lens and every verification is asked again once, since both bounds are in their keys.

[2026-12-25-issue-635-finding-size-mutants.json](2026-12-25-issue-635-finding-size-mutants.json) covers 94e97e4ea...4be915594 with claims in the seven files that guard trust or durability and hold mutants: 245 mutants, 240 killed and 5 equivalent. Each kill ran alone against its named test at 599820c50 or an earlier commit of the branch, and all 42 named tests pass unmutated at 599820c50. The proof found three faults the tests had missed: the replay that wrote again, the refused report that never counted, and a sort that did nothing.
