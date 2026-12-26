# STORAGE-20. A shared record carries no outside text, and readers enforce the classes

Every string in an exported record is one of seven classes:

1. an ID, key, hash or commit;
2. a timestamp Melian made;
3. a code from a closed set;
4. a name from Melian or the base's configuration;
5. a repository path;
6. review content, treated as data;
7. a dismissal's `by` and `reason`.

Anything else becomes the `withheld` sentence. `record-payloads.ts` enforces each class when a record is read, from the same definitions. A refusal names the field and never repeats its text. A store that holds a record written before Melian withheld text fails until the record is removed.

Why: A message from Stryker or Enola could carry a login that a head printed, into records other hosts fetch.

Decided: coordinator 2026-11-16, issues [#496](https://github.com/melian-agent/melian/issues/496) and [#516](https://github.com/melian-agent/melian/issues/516); builder, [issue #548](https://github.com/melian-agent/melian/issues/548); old records refused: maintainer 2026-11-18 (cs), [PR #551](https://github.com/melian-agent/melian/pull/551)

Serves: [promise 16, 17](../promises.md).
