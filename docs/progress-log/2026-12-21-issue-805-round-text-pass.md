# Issue 805: a text pass after the round on b5fb8f9

[Issue #805](https://github.com/melian-agent/melian/issues/805), [pull request #857](https://github.com/melian-agent/melian/pull/857). The full Actions round on b5fb8f9 raised four text defects and two gaps, which the coordinator set as named limits:

- A finding reads verified when a closing claim confirms it or finds it plausible, as the verifier counts both as judged. A new test row holds an all-plausible P1 to verified.
- The design summary states that a dismissal naming a fallen sighting ends its debt, and that a refuted re-sighting does not.
- The decision now amends [the decision that an account names its resolution policy](../decisions/2026-11-16-account-names-its-resolution-policy.md), for which policy a reader applies to a round with a basis.
- `melian dismiss` may name any open fallen sighting, whether or not the finding also stands, and leaves a standing sighting untouched.
- Two new limits: a verifier on a preference-file model writes claims that judge nothing, and a carried finding whose thread was resolved gets no new thread when its file is restored.
