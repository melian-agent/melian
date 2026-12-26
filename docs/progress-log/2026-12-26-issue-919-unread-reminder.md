# A lens is told once what it has not read

Part one of [issue #919](https://github.com/melian-agent/melian/issues/919), by [the decision](../decisions/2026-12-26-a-lens-is-told-once-what-it-has-not-read.md). It serves [promise 13](../promises.md), "A pass means it was reviewed".

- Before a lens with budget left ends, Melian names the files it was given and has not read whole, once, through the `remind` a prober's open attacks already use. The run stores what it was given, in `given`.
- A reminder no model answers leaves the lens's first answer standing.
- Measured first: 48 of 169 full reviews from 12 to 26 December, in which every lens ran, left a file unread, and almost none for want of budget.
- [The mutation proof](2026-12-26-issue-919-unread-reminder-mutants.json) holds 91 mutants in 3 files: 90 killed, each by one named test that passes unmutated, and 1 equivalent.
- Next: count the gaps again over a few real reviews, then part two, the rule itself. On a throwaway prototype it failed more than 600 existing tests, whose fake lenses read nothing.
