# Doctor and the static runner use one project check

On [#1024](https://github.com/melian-agent/melian/issues/1024), doctor and the runner disagreed on a project file with a trailing slash and on a dangling link. Both now ask the execution environment whether the project exists. The runner still refuses paths outside the checkout first. Doctor checks the index and the file on disk before suggesting a package project or counting production files. The core guideline now describes which old notes a short review folds.

On 812dda720 the project table and five setup cases failed. After the change, 36 focused doctor cases and three runner cases passed, as did type checking. A separate checkout run matched all 19 entries in the table. Dropping the disk check for mutation input made the deleted file test lose its warning. The shared lookup moves the runner's existing condition unchanged. It changes no trust or durability decision.
