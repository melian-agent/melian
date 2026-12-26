# STORAGE-10. One verdict-document version chain

The stored document of verdicts, `melian.verdicts`, has one chain of versions, version 18 today. `VerdictState.upgrade` reads every older version through `Verdict.upgrade`, and never invents a field that was absent. A version-1 record can still be read, but needs a fresh review before it is published.

Why: [PR #80](https://github.com/melian-agent/melian/pull/80) and [PR #73](https://github.com/melian-agent/melian/pull/73) each raised the version separately.

Decided: not recorded

Serves: [promise 9](../promises.md).
