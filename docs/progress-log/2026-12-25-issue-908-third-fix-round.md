# The third fix round, and two corrections

For [issue #908](https://github.com/melian-agent/melian/issues/908). A round on [pull request #910](https://github.com/melian-agent/melian/pull/910)'s third fixes, d46044d3c...2c5e86ac3, did not block and left nothing to acknowledge. Both its advisories were right, and both are about documents.

- 200096ee487faf26: the decision said a new review replaces a round an earlier build stored with a check record named `verifier`. It does not. A reader refuses the whole set of records that holds one. The decision now says so, and why the rule stands.
- 993be509d8f38354: the pipeline guideline still said only a lens's or a question's record from a host gives way. It names the verifier too.
