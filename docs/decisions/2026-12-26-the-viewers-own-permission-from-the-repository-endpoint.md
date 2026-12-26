# TRUST-9. The viewer's own permission may come from the repository endpoint

`GitHubProvider.permission(login)` asks GitHub's collaborator endpoint first. A 200 is the answer, even when it names an unknown role. Only when that request fails does Melian try a second way:

1. It asks `GET /user` afresh. The login must equal the one asked about exactly.
2. It asks `GET repos/O/R`. The reply's `full_name` must equal `O/R`, ignoring case.
3. Its `permissions` must be an object, not null and not an array. Melian takes the highest role that is true: admin, maintain, push as write, triage, pull as read.

Anything else is unknown, and every caller treats unknown as no trust. The two answers are never combined.

Why: The cloud session's proxy refuses the collaborator endpoint. So a builder's own head read as untrusted and its probes did not run ([PR #499](https://github.com/melian-agent/melian/pull/499)).

Decided: maintainer, direction 2026-11-17, rule 2026-11-20 (cs), [issue #526](https://github.com/melian-agent/melian/issues/526)

Serves: [promise 17, 20](../promises.md).
