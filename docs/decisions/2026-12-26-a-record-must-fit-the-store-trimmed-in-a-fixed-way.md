# STORAGE-22. A record must fit the store, trimmed in a fixed way, or its check fails

A record holds at most 4 MiB (`recordLimit`). Past that, `runCheck` trims the detail of its last findings, in ID order. A trimmed finding keeps its ID, rule, severity, resolution, place and What to do, and the shorter of its What and its headline. Its Why here says it was trimmed. If the record is still too large, the check fails with `RecordError` `recordTooLarge`, and the review reads not reviewed.

Why: 1,500 changed manifests made a 5 MB record, which the store refused after a verdict was stored.

Decided: maintainer, [issue #605](https://github.com/melian-agent/melian/issues/605), date not recorded (fit 4 MiB, fail closed); trimming and headline are builder and coordinator choices of 2026-11-20 (ratified).

Serves: [promise 13](../promises.md).
