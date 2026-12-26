# PUBLISH-5. A publish task proves its round before any effect

Posting twice is prevented by a stored document of what was published and a check for Melian's marker, never by what a task remembers.

A fresh publication captures the round's ID, verdict, provenance and decision in one transaction. It refuses if the current round changed first. Before it does anything on GitHub, a task needs an adjudication in the index for its revision. The round it is bound to must be the revision's current round, with a saved verdict. It reads that verdict, never the live one. Otherwise it ends superseded, posts nothing and says why.

A task whose pull request changed base or head ends superseded, and the target is checked again before every post.

Why: A retargeted pull request must never get an earlier review, and a resumed task once would have posted a stale pass.

Decided: round binding and the triage guard maintainer, [PR #152](https://github.com/melian-agent/melian/pull/152), dates and places not recorded; rest not recorded

State: built. Decided, not built: a publisher takes the changeset's lease, binds the worst standing round and dismissals, lists again before each effect, and deletes its own post if it lost the lease

Serves: [promise 9, 13](../promises.md).
