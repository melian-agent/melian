# STORAGE-31. A fixed finding's file stays owed until a check confirms the fix

A sighting falls once any path it cites changes. Its lens variant then owes the finding's file while the file is in the change. That is the debt. It ends only when:

- that variant sights the finding again at its severity or higher, and no applying claim refutes it;
- the check below confirms the fix;
- a dismissal names the fallen sighting ([STORAGE-29](2026-12-26-each-sighting-of-a-finding-is-closed-on-its-own.md));
- a person dismissed the report while it stood, and the lens has read it again and says nothing ([STORAGE-25](2026-12-26-a-dismissal-record-is-written-once.md); decided, not built, [issue #889](https://github.com/melian-agent/melian/issues/889));
- a true revert takes the file out of the change.

Otherwise silence ends nothing. Nor does putting back only a file the finding cited.

**Renames.** The debt goes to the file's present path and stays on the old one. Melian follows git's `-B -M -C` from the sighting's head, within 60 s for all heads. Where git cannot say, or finds a copy, every changed file owes it. Three limits are named ([issue #875](https://github.com/melian-agent/melian/issues/875)): moves git does not pair, a chain that leaves the lens's paths, and a sighting again at a new path.

**The check (decided, not built, issues [#895](https://github.com/melian-agent/melian/issues/895) and [#896](https://github.com/melian-agent/melian/issues/896)).** No lens is asked whether something is fixed. A finding whose code has changed closes when both of these hold:

1. The verifier says it is gone. It is shown the earlier finding in its own words, and what changed since.
2. The lens that found it has read the finding's file again, whole, in a finished run, and did not report it.

One round must name both the verifier's answer and the lens's read. Its commit must hold every file the finding cites as it is now. "The lens has read it again" is one test, which a dismissal uses too ([STORAGE-25](2026-12-26-a-dismissal-record-is-written-once.md)). Until both hold, the file stays owed.

- No maintainer's read is owed once both have looked, for a protected finding either ([FINDING-8](2026-12-26-the-trust-floor.md)).
- In a file the change does not touch, no lens is asked to read again. A finding there closes on the verifier's word alone, unless the trust floor protects it. A protected one keeps an `acknowledge` for a person ([FINDING-8](2026-12-26-the-trust-floor.md)).
- A finding a probe proved stays open until a probe planned for it answers it ([issue #922](https://github.com/melian-agent/melian/issues/922)), the change is undone, or a person dismisses it.
- For `untested-behaviour`, the verifier may find it gone by reading that a test now covers it, with nothing run. It must name the test. A builder's own proof still needs a mutation run ([STATIC-8](2026-12-26-tested-means-a-failing-mutation.md)).
- If the lens reports the finding again and the verifier says it is gone, it stays open.
- The check closes only the report it names. It holds while every file it rests on is unchanged. It lapses when the verifier's version changes, or the committed route no longer accepts its model.
- It closes nothing while the changeset holds an unanswered report of planted text ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)) or a lens record older than payload v4. A record the store lacks stops every review counting, and so every check ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)).

**Doubts.** A doubt is a verifier's answer that a finding still holds, or may, when it was asked whether a fix removed it. While it holds, no check of that report ends its debt. It holds until any file it names changes, from any verifier version, route or run, named by a round or not. After that, a confirmation counts only when it names every doubt ever written about that report, and cites every file each doubt cites. So one written before a doubt never counts again.

**Every review asks (decided, not built, [issue #914](https://github.com/melian-agent/melian/issues/914)).** Today a review without `--owed-from` hands nothing and reads no check, so it takes silence as a fix. Every review of a change with open findings is to have the verifier ask about each one: is it still there? Silence is not an answer. A finding nobody could check stays open, and the review says so. It uses the check above, never a second rule. Undoing the change to the file is still enough. It waits for issues [#895](https://github.com/melian-agent/melian/issues/895) and [#896](https://github.com/melian-agent/melian/issues/896).

Why: `correctness` said `total()` could return `undefined`, the author fixed it, and every later round owed the file for good.

Decided: maintainer, all (cs): 2026-12-19 and 2026-12-20 ("847 injection changeset", "847 narrow to revert", "847 remove payoff", "855 verifier judges fixed"), 2026-12-21 ("855 refuted resight keeps debt", "855 untested by reading"), 2026-12-24 ("868 doubt should be keyed to the same key as the fix", "855 doubt follows its files"), 2026-12-26 ("Fix check everywhere"; and "Checker plus reread", which replaces the check in which a lens answered first); renames, and answering every doubt, coordinator; one round naming both looks, a file outside the change, a probed finding, and that "855 untested by reading" passes from the lens to the verifier, coordinator 2026-12-26; rest builder

State: built: the debt, its renames, the rule for doubts, and the reader's half of the older check ([pull request #902](https://github.com/melian-agent/melian/pull/902)). Nothing writes a check yet. What [#902](https://github.com/melian-agent/melian/issues/902) built to hold a lens's own answer is to come out ([issue #895](https://github.com/melian-agent/melian/issues/895))

Serves: [promise 6](../promises.md).
