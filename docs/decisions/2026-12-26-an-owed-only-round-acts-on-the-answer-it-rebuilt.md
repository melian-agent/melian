# STORAGE-32. An owed-only round acts on the answer it rebuilt

An owed-only round reviews only what earlier rounds left owed. `melian review --owed-from <git:remote|dir:path>`, with a plan or without, works out that answer itself before any probe. It gives each lens only the files it owes. A lens name is skipped as `covered` when none of its variants owes a file and triage did not raise it. Every static check and guardrail still runs. A lens may report on a changed file it does not owe.

**Which store.** The base must write `trust.writers: true`, and a fork's head is refused.

- A pull request's `git:` store must be its own repository. Melian judges that on the URL git resolves, over https or ssh, and fetches from that URL.
- "[#7](https://github.com/melian-agent/melian/issues/7)" always means the repository the clone's `origin` names, so a clone of a fork reads the fork's. Whatever gates on an answer must check the repository it names.
- A write goes to the judged address, whatever `pushInsteadOf` says.
- A range reads only a `dir:` store, never the path `--records` writes. A range whose head is checked out is refused.

**The basis.** The account names the policy commit and the store commit the answer read. That pair is its `basis`, `null` for a full round. Only records already in the store before the round began back a `covered` skip.

- The relay, the job that sends a round's records to the shared store, works out the answer again at the basis. It refuses a policy commit other than `--expect-base`, a changeset record past the basis that is not the batch's own, a batch that holds a lens it skips as `covered`, and a `dir:` basis.
- A later reader does the same, and decides the round under the basis's policy alone. So a pass outlasts a tightened policy until the next round. Dismissals come from the tip it reads. One made after the round closes a sighting that still stands and that the round left open, so the round is then decided. A fallen one stays open until [issue #889](https://github.com/melian-agent/melian/issues/889).
- The basis's policy commit must be on the base's first-parent history: the base branch's, or for a range the base it names, never the merge base. Any other reads as not reviewed. A rebase merge defeats this ([issue #911](https://github.com/melian-agent/melian/issues/911)).

**The verdict** is the reader's answer over the store plus this round's records:

- not reviewed while no review counts ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)), a file is owed, a report is open or a check did not run;
- failure when a lens's finding that stands blocks, or this revision's own static or guardrail finding does;
- else success. A standing acknowledge finding is listed for a read, and does not fail the verdict.

**The published status is stricter.** When `melian publish` posts the round, an unanswered acknowledge finding fails `melian/review`, as it does for a full round ([FINDING-3](2026-12-26-an-unresolved-acknowledgement-fails-melian-review.md)). [Issue #918](https://github.com/melian-agent/melian/issues/918) is to make that the default for every round, wherever it ran.

A finding dismissed only on this host still counts.

**After it.** `melian publish` posts a carried finding that stands and blocks or acknowledges, unless one of that ID is already posted. The answer's hash joins the working-state key, so a resumed review whose answer changed starts afresh. It reads the store at its first commit only while [STORAGE-28](2026-12-26-a-coverage-plan-names-what-it-was-computed-from.md)'s freshness rule holds. A host round beside an Actions round can be refused at its relay, and wait for a fresh one.

Why: A round that reviews only what is owed acts on answers it did not compute. A stored answer could be edited, stale or read under another policy.

Decided: maintainer, all (cs): 2026-12-15 (a finding no verifier can judge; a file not owed; publish option A; "policy commit with 805"), 2026-12-20 ("805 name host limit"), 2026-12-21 ("805 basis policy decides", over the coordinator's advice), 2026-12-24 ("877 basis policy on base history", "861 findings follow review"); first-parent history, what a later dismissal closes, `origin`'s repository and matching by ID coordinator; that a published acknowledge fails the status coordinator 2026-12-26, not a ruling; rest builder

State: `--owed-from`, the plan, the basis, the relay's checks and the later reader are built. `--owed-from` still refuses a store that holds a finding that stands or is open, until [issue #861](https://github.com/melian-agent/melian/issues/861). `melian round` does not use it ([issue #806](https://github.com/melian-agent/melian/issues/806))

Serves: [promise 7, 8, 15](../promises.md).
