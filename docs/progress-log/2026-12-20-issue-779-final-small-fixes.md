# Issue #779: merge main, and five small fixes from the rounds on a603063

[Pull request #802](https://github.com/melian-agent/melian/pull/802), for [issue #779](https://github.com/melian-agent/melian/issues/779), conflicted with `main` in item 50 of the implementation plan, which [pull request #838](https://github.com/melian-agent/melian/pull/838) also edited, so GitHub ran no CI after 13ca21e. f72fbf1 merges `main` and keeps both sides' facts in item 50.

The coordinator asked for five commits that change no behaviour, from the own-build and fix-range rounds on a603063, on 2026-12-20:

- b4cce22 answers c377ef8f8fe35d7f: the decision says plainly which credential files the generic names leave readable in an opened directory, and that this is a gap in the rule that no policy opens a secret, taken to the maintainer for a read.
- dfc29d7 answers 428681a3e2a7223b: a name holding U+FFFD is refused whether or not it came from bytes that are not UTF-8, so the refusal now says the name holds U+FFFD, or bytes Melian cannot read as UTF-8.
- 114e6c4 answers 09d5ed0768af2075: a test that an adapter given no grace waits the settings' grace. Turning `??` into `&&`, or dropping the fallback, fails it.
- 44b521c answers 5e5781944ccb7e6f: a test that `start` removes its scratch when making the command's home fails. Moving the `try` after the two `mkdir` calls fails it with `expected [ 'melian-sandbox-j1DNup' ] to deeply equal []`.
- The last commit answers 4687c11749a8760d: the test that makes a name with byte 0xff skips, with its reason on standard error, where the filesystem refuses such a name with `EILSEQ`, as APFS does. The file is not on the macOS list, and Linux skips none of its tests, so none needs listing.

The fix-range round over f72fbf1...e812ca0 found that the grace test had no upper bound (8dfc839491010f1e), so a fallback to a literal 2,000 ms passed. It now also requires the wait to stay under a second, and that mutant, `options.grace ?? 2_000`, fails it.

The race in which `~/.npm/_logs` or `~/.claude/debug` appears between Melian's check and sandbox-runtime's (037b6befc6f90a80, cebec059abddadca) is not fixed here: the coordinator has put it to the maintainer as a fix here or a follow-up issue.
