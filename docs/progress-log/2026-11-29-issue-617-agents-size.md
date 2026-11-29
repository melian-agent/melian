# Issue 617, pull request B: AGENTS.md names the size job

Builder agent: round 4 on [pull request #645](https://github.com/melian-agent/melian/pull/645), at `511abbd51`, raised the acknowledge finding `02b15d4cffb47eb2`. AGENTS.md said the round comment renders the verdict JSON alone, and never mentioned the `size` job. The comment now also carries one line on `melian/state`'s size, and the job that reads it sits beside the jobs that hold logins.

AGENTS.md now says what that line holds and that it comes from counts `TipSize.parse` reads. It also says that the `size` job declares no Environment, holds no token and runs the default branch's build. No code changed, so no test reproduces the finding; the paragraph itself stands in for one.
