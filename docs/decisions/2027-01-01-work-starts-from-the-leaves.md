# Work starts from the leaves

Amends: [Convergence rules for the review loop](2026-10-15-review-loop-convergence-rules.md), that a split adds a stacked pull request: each part starts once the one before it has merged
Amends: [Builders take the next issue themselves](2026-11-08-builders-take-the-next-issue.md), which issue a builder may take while its own pull request is in the queue: one that depends on nothing open, that pull request included

Status: ruled by the maintainer on 1 January 2027, his time, in the coordinator's session, and [recorded on issue #1006](https://github.com/melian-agent/melian/issues/1006): "I'd rather just finish the work properly. Lets work leaf up, only starting on dependent work when the previous one is ready, unless they are truly independent. Also allow that to identify that perhaps the changes belong in one PR." What counts as ready and as independent, and when two changes belong together, are the coordinator's reading.

It changes how we build Melian, and nothing Melian does.

## Problem

`AGENTS.md` told a builder to start the next step on the branch of an unfinished one, "so work never waits on a merge". The next step then took in every later fix of the first, and was proved and reviewed again after each. Some of that review went to code that the next step was to replace.

Example: [pull request #945](https://github.com/melian-agent/melian/pull/945) took six rounds of review on status code that [issue #987](https://github.com/melian-agent/melian/issues/987) is planned to replace.

## Choice

1. **Work starts once everything it depends on has merged.** "Ready" in the ruling means merged, since until then a review may still change it.
2. **Work is dependent unless it is clearly not.** It depends on open work when both change the same code or rule, or when it uses behaviour the other adds or changes. A few unrelated lines in one file do not make it dependent, and two changes to one rule in a document do. Plans, counts and tests of merged code may go ahead.
3. **Before claiming dependent work, the builder asks whether the two belong in one pull request,** and tells the coordinator. They do when one rewrites the other's code, neither is right alone, or one rule settles both. They are then grouped, as [the decision on groups](2026-12-24-one-pull-request-may-close-a-group-of-issues.md) says. It asks first because a claim keeps other builders off an issue nobody is working on.
4. **Rounds have no limit.** A pull request is finished properly before work that depends on it starts.

The rule for two steps that need the same new abstraction goes too. The second would use what the first adds, so it waits, or the two are one pull request.

The rules for a pull request whose base is another branch stay: how to review one, and how the merge queue and the learnings treat one. Such a pull request can still exist, and a review of it must name its own base.

## What it gives up

Dependent work waits for a merge, so a chain of steps takes longer from end to end. Builders work side by side only on independent work, and one may find nothing it can take.
