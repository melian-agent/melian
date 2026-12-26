# LENS-6. `design` owns `reimplements-an-authority`

An authority is a dependency of the base that already gives the answer. The rule reports hand-written code that parses a format, or works out an answer, that an authority gives. The authority must be in the base's manifest or be run by the base's code. A dev dependency counts only where the code runs with it installed.

A finding names the authority and its line in the base, the hand-written lines, and one input the change reads wrong. There is no finding when the change calls the authority. Nor is there one when the change states a gap in the authority, the gap is real and code supports it: "a comment that states a gap is a claim to check, not an exemption."

`design` owns this over `correctness` where design runs. `conventions` owns it where a written standard names the dependency.

Why: [PR #102](https://github.com/melian-agent/melian/pull/102) drew one wrong result a round for eighteen rounds, and no round named the cause.

Serves: [promise 18](../promises.md).
