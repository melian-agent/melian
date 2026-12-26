# STORAGE-24. A round names one account, and every reader re-checks it

An account is the record that says what a round counted. It holds sorted, unique `checks`, `records`, `filled`, `allowSkip` and `producers`, its `resolutionPolicy`, and from version 4 its `basis` ([STORAGE-32](2026-12-26-an-owed-only-round-acts-on-the-answer-it-rebuilt.md)).

Its key holds the revision, the record IDs, the resolution policy and any basis. The other lists follow from those and stay out. A reader refuses an account whose key does not match its payload.

**When a round reads not reviewed:**

- it names a record the store does not hold;
- it does not name exactly one account, or names one of version 1;
- its resolution policy is `null`, the reader has no source of policy, or the two fingerprints differ. "A `null` never matches, on either side.";
- it has two triage decisions;
- its account's checks or skips differ from what the reader's own tier gives for the round's records.

A record of a check outside the tier is no reason to refuse, since it can only add a finding. `static.mutation` may be skipped only when every record of it has a cause that allows it.

**What the reader works out itself.** An account of any version but 1 may fill in only `lens.*`, `decisions.*` and `verifier`. `RecordedRound.verdict` builds its own `TierAccount`, with tier `stages["pull-request"] ?? "full"` and floor `quick`. It adjudicates with `tier.allowSkip(facts)`, never the account's own list. A round with no basis is read under the policy source the reader is given.

Why: A forged account dropped the `static.mutation` record.

Decided: maintainer 2026-11-16 (cs), [issue #425](https://github.com/melian-agent/melian/issues/425) (option B) and [issue #502](https://github.com/melian-agent/melian/issues/502); fill rules and tier re-check coordinator 2026-12-14 to 2026-12-16 (ratified); triage record builder

Serves: [promise 13, 15](../promises.md).
