# A verifier's answer outlives its instructions

Choice: a verifier's answer counts when the version of the instructions it was given under is on a list, and everything it rests on is unchanged: the report it judged, and every file it cites. The list is `countedVersions`, beside the instructions. An entry marked `strict` loses its refutations and its lowerings. Its other answers still count, at the lens's severity.

Amends: [a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), that a judgement applies only under the present verifier version, and that a new version asks every standing finding again
Amends: [a verifier and a second read check a fix](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), what a new verifier version ends

The maintainer ruled "Answers stand" on 28 December 2026, in the coordinator's session, [recorded on issue #963](https://github.com/melian-agent/melian/issues/963#issuecomment-8126498419). It amends his own answer of 21 December, "805 judgement by version": an old judgement stays valid while the verifier's version and accepted model hold. He was told what the last section gives up. It serves promise 4 of [what Melian promises](../promises.md).

## Problem

Melian counted an answer only while the verifier's instructions were the very ones it was given. So one new sentence in them threw away every answer, on every open pull request at once.

Example: [pull request #924](https://github.com/melian-agent/melian/pull/924) passed on 26 December. On 27 December [pull request #939](https://github.com/melian-agent/melian/pull/939) added a paragraph on how to judge a problem that may have been fixed. #924 did not change. Then it did not pass: five findings waited for an answer they already had. Two of them waited for a person, since a probe had proved them and no later review can show its evidence to a verifier.

Asking again is no cure for a wrong answer. A verifier was asked twice under the same instructions, about code known to be unchanged, 59 times. It changed its mind 8 times.

## Why a list, and not every version

A pull request that edits the instructions can be reviewed by its own build. Its answers were given under instructions nobody approved, and its version is on no list, so they count for nothing elsewhere. A login that may write records can forge a listed version, as it could forge the present one before. The list guards against an honest mistake, not an attack.

## Adding a version

Whoever edits the instructions adds the new version, or a test fails. They say there whether the one before it becomes `strict`. Most changes want nothing of the kind: they add a rule for a new kind of question. Mark a version `strict` when the change says its mild answers were wrong, as [pull request #659](https://github.com/melian-agent/melian/pull/659) did when it said that a document disproves nothing.

`strict` can only make a verdict stricter:

- A refutation that stops counting leaves the finding open, and the verifier is asked again. A finding a probe proved waits for a person.
- A lowering that stops counting leaves the finding at the lens's severity.
- An answer that the problem is there stands. If it stopped counting, the finding would be stuck: a later refutation of unchanged code is refused, by the fix check's rule.

The version in use is never `strict`, or no refutation could ever count. The same test holds that.

The list starts with two versions: `b6e9bef5c5d8c3b4`, in use from 5 to 26 December 2026, and the one in use now. No earlier answer could count, since its record does not say which report it judged.

## What stays

- An answer lapses when a file it cites changes, or when the committed route no longer accepts its model.
- A refutation must still outweigh every earlier answer that the problem was there, whichever version gave it.
- A review that reads everything asks about everything it finds. This rule is for answers that come from the shared records.
- A round that names no basis is decided by its own verifier's answers, whatever their version, as before. `strict` does not reach it.
- The keys that let one machine reuse its own finished work still hold the version: [the identity guideline](../guidelines/identity.md) lists them.

## What this gives up

An old wrong refutation, or an old wrong lowering, stands until a file it cites changes, a lens reports the problem again, a person looks, or someone marks its version `strict`. Before, an unrelated edit to the instructions happened to ask again.
