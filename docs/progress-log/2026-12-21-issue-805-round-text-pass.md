# Issue 805: a text pass after the round on b5fb8f9

[Issue #805](https://github.com/melian-agent/melian/issues/805), [pull request #857](https://github.com/melian-agent/melian/pull/857). The full Actions round on b5fb8f9 raised four text defects and two gaps, which the coordinator set as named limits:

- A finding reads verified when a closing claim confirms it or finds it plausible, as the verifier counts both as judged. A new test row holds an all-plausible P1 to verified.
- The design summary states that a dismissal naming a fallen sighting ends its debt, and that a refuted re-sighting does not.
- The decision now amends [the decision that an account names its resolution policy](../decisions-archive/2026-11-16-account-names-its-resolution-policy.md), for which policy a reader applies to a round with a basis.
- `melian dismiss` may name any open fallen sighting, whether or not the finding also stands, and leaves a standing sighting untouched.
- Two new limits: a verifier on a preference-file model writes claims that judge nothing, and a carried finding whose thread was resolved gets no new thread when its file is restored.

The round on 3250c92 found two more, which the coordinator set:

- The section on a finding whose lens has left the policy now lets `melian dismiss` name any open fallen sighting, as the amendment does.
- A resume with no plan fetches `melian/state` again and holds its saved commit to the plan's freshness rule. When a record of the changeset has landed since the first attempt, it reads the tip and starts afresh, and a test in (a2), [issue #861](https://github.com/melian-agent/melian/issues/861), holds that.

The coordinator's host round on fcf96c4 found three more text defects:

- Step 5 no longer says the freshness check never refuses on Actions. A host round's relay or a shared dismissal can land between the plan job and the round job, and a new test row holds the Actions round refused there.
- A dismissal of a fallen sighting applies only while the sighting stays fallen. Once its file is restored, the sighting stands and needs its own claim or dismissal, and a test row holds that.
- The design summary now says a claim names each sighting its verifier was shown, and a static check's claim names none.
