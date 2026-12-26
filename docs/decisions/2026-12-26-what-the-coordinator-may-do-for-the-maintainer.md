# PROCESS-20. What the coordinator may do for the maintainer

The coordinator is the agent that directs the builders. AGENTS.md, Who does what, lists what it may do in the maintainer's place, with every condition, how it says so, and what stays his. It may:

1. dismiss an equivalent mutant;
2. record the read of an acknowledge finding that is a gap he already ruled on, but never one a fix round raised;
3. record a policy notice at `acknowledge` as read when the lines carry out his instruction, and dismiss a finding that restates his ruling;
4. read a policy notice on `scripts/macos-tests.json`;
5. set `melian/review` by [PROCESS-21](2026-12-26-three-reviews-on-one-first-head-a-review-of-each-fix.md).

Only his own read answers a policy notice that blocks, but for one under item 4. None of these holds without the conditions in AGENTS.md. They stay in that file, and not here, because every change to it draws a policy notice for a person to read. A change to them is the maintainer's to read, even when it carries out his ruling. Delegations held in session memory before 2026-11-29 are withdrawn.

Why: Four delegations held in memory contradicted active decisions. Then pull requests waited for him to read back what he had just ruled.

Decided: maintainer, all (cs): 2026-11-29 ("agree with all"), 2026-12-12, 2026-12-20 ("if a policy change is due to my instructions, you can assume it is read"; "dismissals that restate my ruling, also delegated"), 2026-12-24 ("874 test list read. also this doesn't require my approval from now on"; and item 5, "delta merge now"), 2026-12-26 (that a blocking notice is his: "all as recommended", to a list that held "927 blocking is mine"); conditions, and that they stay in AGENTS.md (2026-12-26), coordinator

State: in use. Item 2 needs a new form once [issue #918](https://github.com/melian-agent/melian/issues/918) is built, since no round with an unanswered acknowledge finding will then set `success`

Serves: none; it says how the team works.
