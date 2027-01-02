# The rename rule stays

For [issue #1055](https://github.com/melian-agent/melian/issues/1055). When a file with an open finding is renamed, [Melian follows the finding to the new name](../decisions/2026-12-20-a-fixed-findings-debt-follows-a-rename.md). No stored finding had needed it, so the maintainer ruled on 2027-01-02: "drop it only if the test passes". It does not pass.

The case that slips through is a file the change itself added. Its old path is in neither the base nor the head once it is renamed. That is also how an undone change looks, and an undone change ends a finding with nobody asked. Only git's answer, that the file moved, tells the two apart. With that lookup removed, all three cases end the finding: a plain rename, one that edits the cited line, and a move out of the folder its lens reads.

For a file the base already holds, the finding stays open either way.

Six tests on a real repository now hold this. They passed on the rule as it was, so nothing in the code changed.

The lookup serves two rules, and only one of them needs it. Without the other, which asks the file's own lens to read it again under its new name, every case still stays open and goes to a verifier.

One gap was found and not fixed. Git calls a file moved only while half of it is unchanged. Rename a file the change added, rewrite more than half of it, and the finding ends with nobody asked, though its lens does read the new file.
