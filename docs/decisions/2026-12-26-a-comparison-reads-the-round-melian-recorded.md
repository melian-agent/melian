# EVAL-4. A comparison reads the round Melian recorded, only when it is decided, and by who owns it

"A stored round is found by what Melian recorded about it, never by the range that made it." Across hosts a round is named by its record ID. `r<n>` is one host's label, and the value `--round` takes. A round's own records are frozen once written.

**Only a decided round at the right head.** `melian compare` refuses when GitHub's head differs from the stored review's head. It accepts only a current, decided verdict. Before it starts, and again in the commit that writes, it checks the indexed task, the recorded decision and the findings version. Otherwise it fails with `CompareError` `notReviewed`.

**Which rounds belong to pull request N.** GitHub's list of commits and force pushes says which heads belong to it. A round that `melian review "#N"` made belongs to N by its own record. So does a range round that was published to N. Any other round belongs only when its head is on that list and its base is the exact merge base.

- One that also fits another pull request is ambiguous.
- One with another base is foreign, and is never written.
- One whose head GitHub no longer lists is unattributed.

An ambiguous or unattributed round is written only when `--round` names it. A `--round` whose range resolves to another changeset is refused before any store opens. `melian compare refresh "#N" --accept` is the maintainer's audited way out when GitHub's answer changes.

**Which round a write picks.** A comparison write on `#N` with no `--round` picks the newest decided round.

**Export.** Core's `PullRequestMembership.storedOwnership` decides who owns a round, with no git or network. The round's own record comes before a publication. The repository matches in any letter case, the number exactly. With a saved snapshot, an offline export includes its members and every round in the state directory that the pull request surely owns. It leaves out new unknown ones. It refuses with `MembershipError` when a saved member is now foreign. Without a snapshot, it takes the pull request's own store less foreign records. Added rounds follow the saved ones in the order they were made, then by ID.

Why: After a merge, `compare` and `findings` could not reach stored rounds, and five records were written by hand. An interrupted dismissal left an old verdict that comparison read as live. A new push's second round was hidden until another refresh.

Decided: the rules not recorded, after two attacks and Codex's review ([PR #148](https://github.com/melian-agent/melian/pull/148), [PR #162](https://github.com/melian-agent/melian/pull/162)); which round a write picks coordinator (ratified); the order of added rounds maintainer 2026-11-21 (cs), [PR #613](https://github.com/melian-agent/melian/pull/613): "absolutely amend, stable order is it"; round naming by [STORAGE-16](2026-12-26-hosts-share-immutable-records-behind-a-store-port.md)

State: built, but for two parts. The list needs GraphQL, so it is read only on a host. A write on `#N` takes no `--round` yet, and goes to the stored review of the pull request's head

Serves: [promise 13, 18](../promises.md).
