# PUBLISH-18. The milestone 3 Actions host recovers by events, not a sweep

The Actions host is to start from `workflow_dispatch`, with a changeset as input. A second workflow, started by `workflow_run`, and an index of state with a cap on attempts are to recover failures. There is no scheduled sweep.

Why: Recovery by events costs nothing when idle, and a sweep can be added later without changing state.

State: decided, not built (`melian-round.yml` starts from `workflow_dispatch` by pull request number; no recovery workflow or attempt cap exists)

Serves: [promise 9](../promises.md).
