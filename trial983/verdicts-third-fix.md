# Verdicts on the third fix, findings 51 to 70

The fix is `534a4ef6a...33101d07a`. The list is `trial983/list.md` at `ce4060a9d`. Judged on 31 December 2026 by the builder in session `session_01JQ8GN7MwsupStt5dpmhevG`, who wrote none of this code.

**Blind.** I had not read issue #983, pull request #968 or its reviews, and did not open them. I read the list, the code at `33101d07a`, its history up to there, `AGENTS.md` and the check's own decision file at that commit.

**How.** I ran the check at `33101d07a` on small scratch repositories, one per claim, and applied each code change a test-gap claim describes. "Line" is in `scripts/check-tsdoc.mjs` unless another file is named.

**What I took "worth raising" to mean.** The problem exists, nothing in the repository already accepts it, and code this repository allows can meet it. Seriousness is low throughout: the check guards where comments go, not what ships.

| # | Verdict | Serious | Group | New or old | What settled it |
| --- | --- | --- | --- | --- | --- |
| 51 | Real | P3 | A | New: the fix added the line | Progress log line 8. The sentence has 38 words, and `AGENTS.md` asks for about 25 |
| 52 | Noise | | | Old | The decision, "What it does not see": "A new breach under the name of an old one". It exists, and is accepted there in writing |
| 53 | Real | P3 | B | New: on line 97, which the fix added | Line 97. Run: a destructured default gives `{}`, where a plain default gives `open.o.limit` |
| 54 | Noise | | | Old | `.gitignore` lines 1 and 2. Git ignores `dist/` and `node_modules/` anywhere, so no such source file reaches the repository |
| 55 | Real | P3 | C | Old: line 98 | Line 98. Run: with `.every` in place of `.some`, all 18 tests pass |
| 56 | Noise | | | Old | The same line of the decision as 52 |
| 57 | Real | P3 | D | Old: lines 64 to 69 | Line 68. Run: a default reached only by a star, a name the entry point shadows, and a name two stars share all give `{}`. The compiler says `index` has no default export |
| 58 | Real | P3 | A | Old: this fix did not touch the line | Progress log line 7. Its sentences have 37 and 30 words. The finding says this change added them, which is wrong |
| 59 | Noise | | | Old | Line 24. It exists: an excluded file gives `{}`. But the same edit takes the file out of type checking, in plain sight in `tsconfig.json`, and an author who would do that could edit the check |
| 60 | Real | P3 | E | New: on line 31, which the fix rewrote | Line 31. Run: with the `node_modules` clause deleted, all 18 tests pass. Its second example, `path.includes("/node_modules/")`, changes nothing, since every path starts `packages/` |
| 61 | Real | P3 | D | Old | As 57 |
| 62 | Real | P3 | B | New | As 53. Its second case, a class property's value, also gives `{}` |
| 63 | Noise | | | Old | The decision, "What it does not see": "A block the compiler attaches to nothing". Its own example is wrong: a block at the end of a file is reported, as `(no name)` |
| 64 | Noise | | | Old: line 96 | `AGENTS.md` line 40 and `erasableSyntaxOnly` in `tsconfig.base.json`. The wrong answer is real, `N.f` and `N.max`, but this repository bans namespaces |
| 65 | Real | P3 | A | Old: this fix did not touch the lines | Lines 47 and 48. One sentence of 32 words |
| 66 | Noise | | | Old | As 64 |
| 67 | Real | P3 | B | New | As 53. Run in its own form, with no outer default: `{}` |
| 68 | Noise | | | Old | As 63. Run: trailing blocks in a class, an interface, an object and a function all give `{}`, on a line of their own too |
| 69 | Real | P3 | E | New | As 60. Run with its own change, `includes("node_modules/")`: all 18 tests pass |
| 70 | Real | P3 | B | New | As 53 |

**12 real, 8 noise.** The 12 are five problems.

| Group | The problem | Findings |
| --- | --- | --- |
| A | Sentences past the length `AGENTS.md` asks for | 51, 58, 65 |
| B | A default that is not the parameter's own still passes | 53, 62, 67, 70 |
| C | No test holds a private member with a second modifier | 55 |
| D | Star exports are worked out by hand, more loosely than the compiler does | 57, 61 |
| E | No test holds the `node_modules` skip | 60, 69 |

The noise falls into four problems too: 52 and 56; 54 and 59, files the program does not hold; 63 and 68; 64 and 66.

## Where another judge could differ

- **52, 56, 63 and 68** describe true gaps. I called them noise because the decision accepts them in writing. A judge who counts an accepted gap as real would have 16 real.
- **59** is the closest call. A check that refuses a missing entry point could refuse any missing file.
- **64 and 66** would be real in a repository that allowed namespaces.
- **58 and 65** are real breaches on lines this fix never touched. A review of the fix alone need not have raised them.
- **B** is the one I would fix. The fix's own progress entry says a comment in a parameter's default is caught, and one common way of writing a default is not.

## A slip of mine, corrected

My first probes put the comment on the same line as the opening brace. The compiler attaches no comment there, so even a plain default gave `{}`. I ran 53, 62, 67 and 68 again with the comment on a line of its own. The table uses those runs. The scenarios in 53, 62, 67 and 70 are written on one line, so typed exactly they pass for that second reason as well.
