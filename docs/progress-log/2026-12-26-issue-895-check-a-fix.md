# A fix is checked by a verifier and a second read

[Issue #895](https://github.com/melian-agent/melian/issues/895), stacked on [pull request #937](https://github.com/melian-agent/melian/pull/937). It serves promises 6 and 7 of [the promises page](../promises.md): a fix is checked, not assumed, and a pull request can pass again once its findings are fixed.

- The coverage reader closes a finding whose code changed once the verifier says the problem is gone and its lens has read the file again without reporting it. The lens's own "fixed" answer, which nothing wrote, is no longer read.
- Every open finding is a candidate at each new commit. A plan is version 4, whose candidates name the answers they have had.
- The verifier is shown what changed since and its earlier answers. A "gone" must name each earlier "still there" and what changed since it. Verification tasks are version 9.
- `melian coverage` and a review that is not reviewed say what an open finding waits for, and the command that ends it.
- [The decision](../decisions/2026-12-26-a-verifier-and-a-second-read-check-a-fix.md) gives the rule.

Whole reviews on a real repository, with a scripted model, found three defects before any reviewer did:

- A renamed file read as an undone change, so its finding closed with nobody asked.
- A fix in a new file read as unchanged, so an honest "gone" was refused.
- A round that carried an earlier answer failed to write its record.

Two older tests changed meaning. A confirmation by an earlier verifier must now be named by a refutation, where it was ignored before. A finding whose code changed is asked about again, where it waited for a revert.
