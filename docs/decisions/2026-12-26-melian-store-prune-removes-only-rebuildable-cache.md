# STORAGE-14. `melian store prune` removes only rebuildable cache

The command only lists what it would remove. `--apply` removes it. It removes these kinds and no others:

- graphs created over seven days ago whose tree no live branch, remote branch or worktree `HEAD` holds. A ref under `refs/melian/pull/` does not count as live;
- graphs that cannot be read, after a day;
- coverage with no graph;
- mutation caches idle for over 14 days.

It removes nothing while a static check runs. It never removes changeset files, `scripted/`, tool entries or names it does not know. The stores of merged changesets stay until the shared record holds them.

Evidence of what a review missed is kept ([EVAL-7](2026-12-26-a-valid-miss-keeps-its-evidence-in-a-bounded-private-directory.md)). A folder `evidence/<changeset>/<round>/` whose newest file is over 90 days old is listed, and `--apply` removes none until [issue #633](https://github.com/melian-agent/melian/issues/633).

Why: The store held 15.7 GB of changesets and 7.8 GB of cache, and grew 0.4 GB a day.

Decided: maintainer 2026-11-14 and 2026-11-15 (merged changesets wait; the plan-to-removal window) and 2026-11-21 (90 days, [issue #627](https://github.com/melian-agent/melian/issues/627)), all (cs); the two-step split coordinator; rest builder

State: partly built; no removal of merged changesets or evidence

Serves: [promise 23](../promises.md).
