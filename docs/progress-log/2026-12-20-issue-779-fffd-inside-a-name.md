# Issue #779: test the U+FFFD refusal on a name that holds more than U+FFFD

[Pull request #802](https://github.com/melian-agent/melian/pull/802), for [issue #779](https://github.com/melian-agent/melian/issues/779). The own-build round on 588bacf found that the walk's refusal of a name holding U+FFFD was tested only on a name that is U+FFFD alone (df1356136566bc30). Changing `entry.name.includes("\u{FFFD}")` to `entry.name === "\u{FFFD}"` kept every test green, while a name such as `a-\xff-b` would then open.

The coordinator asked on 2026-12-20 for a test-only commit with two names. One test opens a directory holding the UTF-8 name `a-\u{FFFD}-b`; the other holds `a-` then byte 0xff then `-b`, and skips with its reason where the filesystem refuses that name with `EILSEQ`. Each expects the refusal.

The mutant was run by hand at 588bacf plus this commit, against each test alone, with a scratch runner that checks the replaced text and restores the file. Each test passed unmutated, collected one test, and failed under the mutant: two runs, two kills. The instrumenter does not offer this mutant, so it is a hand mutant and no inventory row records it.
