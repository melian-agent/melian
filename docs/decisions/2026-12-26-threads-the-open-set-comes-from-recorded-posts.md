# PUBLISH-6. Threads: the open set comes from recorded posts

Only findings that Melian recorded as posted are open on a pull request. A round that was never posted leaves nothing behind. Melian writes the current status before it reads any thread or marker.

**When a finding returns.** One that was not dismissed reuses its old thread only if that thread is open and has no answer, in Melian's own journal or on GitHub. Melian never reuses a thread a person resolved. Nor does it post the open finding again because of it.

**When a finding is fixed.** Melian adds the commit to its comment and resolves the thread. Today a full review takes silence as the fix. [Issue #914](https://github.com/melian-agent/melian/issues/914) is to have it ask first ([STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md)), and the reply then says which review checked the fix. Reusing a thread cancels, in the same commit, every resolution still owed on it.

**When a finding is dismissed after it was posted.** It gets a reply, `Dismissed at <head>:` with the reason, or a line in the body, and leaves the open set. If it reopens, it gets a new thread. Replies never name the dismisser. A dismissal given a new reason posts a new reply in the thread, and no review.

**When a new review is posted.** Melian posts one at a head only when what is open changes, which `Verdict.fingerprint()` decides. When a reworded finding takes over the dismissal of an older one, it moves to the dismissed list, and that posts a review. If it later rests on another dismissal, nothing open changed, so no review is posted.

**Whose marker counts.** A marker is hidden, signed text in a post that says Melian wrote it ([TRUST-5](2026-12-26-a-marker-is-proved-by-a-secret-or-a-record.md)). It counts when its signature verifies and its author is the token's login. When Melian does not know its own login, a signature alone is to prove nothing about a review or a thread. Melian then adopts neither, as the ledger comment's rule already says ([PUBLISH-3](2026-12-26-status-first-one-ledger-comment-a-projection-of-the-store.md)). Decided, not built: [issue #154](https://github.com/melian-agent/melian/issues/154).

On `main`, when Melian cannot learn its login, the signature alone decides. Nobody can forge a marker, but anyone who can read the pull request can copy one. So after a crash between posting a review and recording it, a copy can make Melian take a stranger's review or threads as its own. It can then take that stranger as the author of the ledger comment. The new rule has a price: a login Melian cannot learn, such as an installation token's, means a review posted just before a crash is posted again. A marker never changes a verdict, and never sets a passing status. [TRUST-5](2026-12-26-a-marker-is-proved-by-a-secret-or-a-record.md)'s record is to end the need for a login. [Issue #154](https://github.com/melian-agent/melian/issues/154) also holds the wider question of who posted what when the token changes.

Why: A failed reply left a thread open for good, and blocked merges that need every conversation resolved. Who dismissed a finding is not what is open.

Decided: owed threads ([issue #132](https://github.com/melian-agent/melian/issues/132), [PR #155](https://github.com/melian-agent/melian/pull/155)) and the rest not recorded; what posts a new review maintainer 2026-11-15 (cs), [issue #334](https://github.com/melian-agent/melian/issues/334), "Agree" to option 1, and 2026-11-16, "agree" to the amendment; that a signature alone adopts nothing coordinator 2026-12-26, not a ruling; what `main` does was read in the code and not run

State: built, but for the rule on an unknown login (moving the journal into shared `post` records is decided in the shared-record decision, not built; [issue #482](https://github.com/melian-agent/melian/issues/482) holds changing what is cut)

Serves: [promise 3, 4, 6, 9](../promises.md).
