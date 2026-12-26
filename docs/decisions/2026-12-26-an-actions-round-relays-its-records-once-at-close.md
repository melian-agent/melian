# PUBLISH-16. An Actions round relays its records once, at close, under the approved base

To relay is to send a round's records to the shared branch, `melian/state`. The round job runs head code and cannot write that branch. So the `record` job does it, with no Environment and only `contents: write`. It runs after `melian review` returns, and sends one batch that holds exactly one round.

The relay and its `--check` share `checkApproved`. It refuses unless all of these hold:

- the pull request still merges into the default branch;
- the approved base and head are whole SHAs;
- the pull request's head and the fetched revision equal the approved head;
- the approved base is in the base branch's history;
- the revision diffs from the merge base of the two.

Policy, `trust.writers` and tier come from the approved base, not the branch's tip. A batch with a basis is also held to [STORAGE-32](2026-12-26-an-owed-only-round-acts-on-the-answer-it-rebuilt.md).

**Bounds.** A relay reads at most 2,048 directory entries, 512 files, 4 MiB a file, 8 MiB in all, and 64 triage, telemetry and early lens records. Past any of them it refuses the whole batch, and the round's records are not shared. So three records that each fit the store can be refused together ([issue #626](https://github.com/melian-agent/melian/issues/626)).

**Two named limits, accepted.** A process that could write in the round job outside the sandbox could change the checked records before they are uploaded. A writer working beside the relay could swap a record file, or a folder above it, for a link after the relay lists them. No such writer runs in either job: head code runs only inside the probe sandbox, and the `record` job runs none.

Why: Rounds take up to 150 minutes while `main` merges hourly, so most records would never relay ([PR #576](https://github.com/melian-agent/melian/pull/576)).

Decided: maintainer 2026-11-18 ("a merge during a round keeps its records"), 2026-11-20 (at close) and 2026-12-26 (the two limits), all (cs); the guard's form coordinator

State: built; partial relays wait for [issue #602](https://github.com/melian-agent/melian/issues/602)

Serves: [promise 8, 15, 17](../promises.md).
