# PROCESS-13. The plan's work lives in GitHub issues, and a workflow sets the claim labels

AGENTS.md, Work from issues, states the rules: an issue is a step's brief, who may write one, how a builder claims it, and how a group of issues shares one pull request. There is no dispatcher.

**The labels.** `.github/workflows/claim.yml` sets them. It has `issues: write` alone and one pinned script step, and puts no comment's text into a command. It reads the whole issue timeline in GitHub's order:

- a writer's `status: ready` label opens the issue;
- the first writer's `Claim:` after it sets `status: in progress`;
- a writer's `Released:` opens it again.

A writer is a login whose `permission` is admin or write, or whose `role_name` is admin, maintain or write, read when the workflow runs. No other label edit moves the state. To withdraw an issue from claims, close it. Removing `status: ready` does not. One limit is accepted: a timeline page that shifts between fetches can drop a label until the next comment.

Why: Briefs in the coordinator's scratch files were invisible to cloud builders. Their GitHub App could not edit labels, and every rule that read label edits lost to some order of events.

Decided: issues as briefs not recorded; taking the next issue maintainer 2026-11-08; groups maintainer 2026-12-24 (cs), "We want one of the issues to become a hub issue ... and link the others as dependencies", the direction of the links and the limits coordinator; that only comments and a writer's `status: ready` move the state, and the paging limit, maintainer, [PR #274](https://github.com/melian-agent/melian/pull/274), date and place not in the file; the rest not recorded

Serves: none; it says how the team works.
