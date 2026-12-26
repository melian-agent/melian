# The stored-round reader checks the account against its tier

Status: the coordinator's direction of 2026-12-15 on [issue #810](https://github.com/melian-agent/melian/issues/810#issuecomment-7722838071), on approach, and the builder's revised design in [the comment after it](https://github.com/melian-agent/melian/issues/810#issuecomment-7722852709). It is not a maintainer's ruling.

Amends: [One class decides which skips let a review pass](2026-11-17-tier-account-decides-allowed-skips.md), who calls `refusal`: the stored-round reader does, as the relay does.

## Problem

Two readers take a round's account from the record store. The relay of [issue #397](https://github.com/melian-agent/melian/issues/397) checked the account against its tier with `TierAccount.refusal`. The reader behind `melian findings --records`, `RecordedRound.verdict`, did not. It adjudicated with the account's own `allowSkip`.

Example: a round's mutation check timed out, and its account allows `static.mutation` to skip anyway. No tier gives that skip, since a timeout is no leave. The relay refused the batch with `otherSkips`. The reader passed the round.

## Decision

`RecordedRoundContext` takes a required `tier`, a `TierAccount`, as the relay's run does. The CLI builds it once, in `ReviewSource.tierAccount()`: it loads the policy's configuration, takes the tier `stages["pull-request"] ?? "full"`, loads the lenses, and selects them at floor `quick`. `melian records relay` and `melian findings --records` both call it.

After the resolution-policy check, the reader builds the round's facts with `roundFacts`, the function the relay uses, and calls `tier.refusal(account, facts)`. A refusal reads as not reviewed. The `records` check's reason names the code, and for a policy read from a commit, that commit: `round <id> has an account that differs from what the tier of the policy at <commit> and the round's own records give (otherSkips)`. The reader then adjudicates with `tier.allowSkip(facts)`, never the account's list.

`roundFacts` owns the rule that a review decides triage once a round. A round whose counted records hold two triage decisions has no facts: the reader reads it as not reviewed, and the relay refuses it with `triageCount`. The relay keeps its batch-wide count too, since it also bounds triage records no account counts. The reader checks this while it gathers the round's pieces, before the resolution-policy check, so its reason says so and names no refusal code.

The reader does not apply the relay's `otherCheck` rule, which refuses any record that names a check outside the tier. Such a name cannot excuse a skip: `refusal` compares `allowSkip` with the tier's own list, and `Manifest.complete` reads only the account's checks. A producer outside the tier only adds findings, which can block a round and never pass one. So the two readers can answer apart on such a batch, and the reader is never the more lenient. Where the account itself names a check outside the tier, the reader refuses it with `otherChecks`.

## What it gives up

The two readers agree only under one policy commit. No record names the policy commit its writer read, so a reader decides under the commit it reads: the trusted base on this host. A reader whose tier differs from the writer's reads the round as not reviewed. A reader whose `checks.allowSkip` is wider can pass a round the relay refused. Either answer follows a base the reader trusts. Agreement across commits needs a new stored fact, the account naming its writer's policy commit, and this decision does not add it. The maintainer ruled on 2026-12-15, in the coordinator's session, that [issue #805](https://github.com/melian-agent/melian/issues/805)'s decision settles that question, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/810#issuecomment-7723981063).

The check closes a disagreement between an account and its own records. It is no boundary against a store's writer: with `trust.writers` on, whoever can write an account can also write a check record that says the check ran.

What starts reading as not reviewed: a round whose account's checks or skips differ from what the reader's tier gives; a round reviewed at a tier other than the pull-request stage's; a version-2 round whose lenses triage skipped, exported before rounds carried a triage record; and a round that counts two triage decisions.
