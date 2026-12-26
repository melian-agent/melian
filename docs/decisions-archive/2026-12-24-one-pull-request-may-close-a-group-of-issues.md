# One pull request may close a group of issues

Status: ruled by the maintainer on 2026-12-24, in the coordinator's session: "We want one of the issues to become a hub issue (or create a new hub issue if needed) and link the others as dependencies. Then our build loop becomes identify issues that can be claimed as one PR, link them up and do them. so incrementally it'll do the right thing even if we don't have them grouped yet." The direction of the links, and the limits on what joins a group, are the coordinator's.

Amends: [The plan's work lives in GitHub issues](2026-10-26-plan-as-issues.md), that one issue is one pull request

## Problem

Each issue got a pull request of its own, so issues about the same code were fixed one at a time. Each paid for its own branch, gate and three reviews.

Example: [issue #743](https://github.com/melian-agent/melian/issues/743) and [issue #787](https://github.com/melian-agent/melian/issues/787) report the same failing test. On 2026-12-24 the repository had 284 open issues, and GitHub showed no pull request merged that month as closing more than one.

## Choice

**One pull request closes one issue or one group.** A group has a hub: the issue that best states the whole, or a new one when none does. The builder claims the hub alone, and links the others only once its claim has won. A builder that lost the claim has then changed nothing. The coordinator opens a new hub, since only a writer's `status: ready` label lets a builder claim one.

**Each other issue in the group is marked "blocked by" the hub.** A builder already takes no issue with an open blocker, so nobody starts a member alone, and the claim rule needs no change. The other direction would fail: a hub blocked by its members could never be claimed.

**Grouping is a step of the loop, not a project.** When a builder has claimed an issue, and before the coordinator marks one `status: ready`, they search the open issues for others that the same change would settle, and link those. The backlog need not be sorted for this to work.

An issue joins a group only when all of these hold:

1. It touches the same code as the hub, or the same rule settles it.
2. It waits on no ruling, nobody has claimed it, and it is in no other group.
3. It is `status: ready`, or the coordinator agrees that it joins. Many issues are parked on purpose.
4. Nothing else that is open blocks it, or the hub waits on the same thing.
5. The group holds at most ten issues, the most the timeline script reads, and stays under about 3,000 changed lines, where [the convergence rules](2026-10-15-review-loop-convergence-rules.md) split a pull request.
6. It does not hold up a hub that other work waits on.

Each member keeps its own "Done when", its own failing test and its own commits, so a reviewer can check each one. A member that proves larger than it looked leaves the group: its link and its `Closes` line go, and a comment says why.

A step too large for one pull request is still split into several issues.

## What it costs

A finding on one member holds up the others in the same pull request. A larger pull request is also reviewed less closely for its size. The limits above keep both small, and a member can leave. Two builders who link one issue within the same minute can both take it; each reads the issue's links again after adding its own, and the later link goes.
