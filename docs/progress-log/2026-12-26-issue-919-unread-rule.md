# A review with an unread file is not reviewed

Part two of [issue #919](https://github.com/melian-agent/melian/issues/919), by [the decision](../decisions/2026-12-26-an-unread-file-is-not-reviewed.md). It serves [promise 13](../promises.md), "A pass means it was reviewed".

- A lens that leaves a file it must read unread records `ended` with the cause `unread`. The verdict, the shared records and the rule for reuse follow from that record.
- The coverage reader still counts the files such a run read, so the next review owes only the rest.
- The shared fake model reads the files a lens is told of. That kept most tests as they were: 80 needed a change, where more than 600 failed without it.
