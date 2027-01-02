# The rename rule stays

For [issue #1055](https://github.com/melian-agent/melian/issues/1055). When a file with an open finding is renamed, [Melian follows the finding to the new name](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md). No stored finding had needed it, so the maintainer ruled on 2027-01-02: "drop it only if the test passes". It does not pass.

The case that slips through is a file the change itself added. Its old path is in neither the base nor the head once it is renamed. That is also how an undone change looks, and an undone change ends a finding with nobody asked. Only git's answer, that the file moved, tells the two apart. With that lookup removed, all three cases end the finding: a plain rename, one that edits the cited line, and a move out of the folder its lens reads.

For a file the base already holds, the finding stays open either way.

Six tests on a real repository now hold this. They passed on the rule as it was, so nothing in the code changed.

A simpler rule was tried in its place: ask a verifier whenever the change has gained a new file. It kept all six open, and a rewritten rename too. It would also have asked about 50 of the 52 findings that an honest undo ended in the shared records, and it missed code moved into a file already in the change. It was dropped.

One gap remains, in two forms. [The decision](../decisions/2027-01-02-a-rewritten-move-can-read-as-an-undone-change.md) names it as a limit, and two tests pin it.
