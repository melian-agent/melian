# A lens is told once what it has not read

Part one of [issue #919](https://github.com/melian-agent/melian/issues/919), by [the decision](../decisions/2026-12-26-a-lens-is-told-once-what-it-has-not-read.md). It serves [promise 13](../promises.md), "A pass means it was reviewed".

- Before a lens with budget left ends, Melian names the files it was given and has not read whole, once, on the model that answered. The run stores what it was given, in `given`.
- When that model does not finish, the lens's first answer, the files it had read and its plan stand, from `told`, and its record says so.
- The first reviews of [pull request #946](https://github.com/melian-agent/melian/pull/946) found five defects in the first build. Each has a test that failed first:
  - A reminder that moved to another model could fail a finished lens.
  - A file read before the model refused it counted as read.
  - A failed reminder kept a new plan.
  - A refusal left no trace.
  - A lens whose last answer spent its tokens was still told.
- Measured first: 48 of 169 full reviews from 12 to 26 December, in which every lens ran, left a file unread, and almost none for want of budget.
- The review of those fixes found two more: a run whose reminder went unanswered could be reused, and a plain repeat of the review attached to it. Both now ask the lens again.
- The first real review with it told 5 of 10 lens conversations what they had not read. Each then read it all, for $0.61 of $15.10, and reported nothing new.
- [The mutation proof](2026-12-26-issue-919-unread-reminder-mutants.json) holds 143 mutants in 3 files: 137 killed, each by one named test that passes unmutated, and 6 equivalent.
- Next: count the gaps again over a few real reviews, then part two, the rule itself. On a throwaway prototype it failed more than 600 existing tests, whose fake lenses read nothing.
