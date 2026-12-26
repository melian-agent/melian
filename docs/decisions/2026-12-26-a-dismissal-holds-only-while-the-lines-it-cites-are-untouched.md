# FINDING-20. A dismissal holds only while the lines it cites are untouched

A dismissal holds only while all four are true:

1. It has a kind, and Melian kept the finding as it was dismissed. An older one that lacks either holds nowhere.
2. Every region it rests on is untouched now, and every `--mitigated-by` file is exactly as it was. The regions are the finding's own lines and each evidence location of every claim it carries.
3. Every line a sighting cites lies inside those regions, as mapped to now, on the same path and side. A sighting that cites a line outside them is a new finding.
4. [FINDING-5](2026-12-26-a-findings-trigger-decides-whether-its-dismissal-reopens.md)'s trigger keeps it.

**What "untouched" means.** `LineMap` alone decides it, from git's own diff, with the attributes of the review's base. Each of these ends the dismissal:

- an edit inside a region, or on the line beside it;
- a move or a rename;
- a changed file git cannot diff as text;
- a changed region on the base side, when `main` is merged;
- a commit the clone lacks.

A regular file that did not change keeps the dismissal. A symlink or a submodule ends it, changed or not, except at the commit it was made on. Nothing new is stored, and one module serves every reader.

**An edit elsewhere in a cited file** does not end a dismissal by these four. In shared records, a version 3 dismissal is to ask one thing more (decided, not built; [STORAGE-25](2026-12-26-a-dismissal-record-is-written-once.md)).

**The next pull request (a goal, to be designed, [issue #885](https://github.com/melian-agent/melian/issues/885)).** A dismissal belongs to one pull request today, so the same false alarm comes back on the next. A dismissed finding should stay dismissed on the next pull request that touches the same unchanged code.

**On the host.** Melian tests this in the commit after checks and lenses, before the verifier. It stores that a dismissal reopened, so a revert does not bring it back there. If git cannot start, or a snapshot cannot be read, the review ends not reviewed.

**In shared records.** The coverage reader follows the same rule through the same code. It stores nothing, so there a revert brings a dismissal back. It skips a dismissal record filed under another finding's ID. `RecordedRound` reads a round beside one as not reviewed ([STORAGE-25](2026-12-26-a-dismissal-record-is-written-once.md)).

**Named limits.**

- A wider citation of untouched code reopens.
- Two producers may report spans that normalise alike, with the narrower one winning. That finding cannot stay dismissed ([issue #885](https://github.com/melian-agent/melian/issues/885)).
- A change that alters what the cited lines mean, without touching them, keeps the dismissal.
- A third review can make a stale one current again, and a stale lens report can reopen a newer dismissal ([issue #883](https://github.com/melian-agent/melian/issues/883)).
- A comparison refuses a verdict while its revision is under review.
- The host keeps one dismissal of a finding, and the coverage reader every one that still counts. So a finding can be open on the host and dismissed in the reader.

Why: "if the code for the original finding has changed ... it is a new finding, and the previous dismissal is irrelevant." The host kept a dismissal after a push rewrote a line it cited.

Decided: maintainer 2026-12-12 ([issue #775](https://github.com/melian-agent/melian/issues/775)), 2026-12-20 ("807 cited lines", "807 subset"), 2026-12-21 ("807 contain not overlap", over the coordinator's and builder's advice, "807 name stale verdict", "807 sticky reopen named"), 2026-12-26 ("Dismissals carry over", a goal), all (cs); unchanged entries, symlinks, and which producers count coordinator; mechanism, and how the coverage reader applies the rule, builder

State: built, but for the next pull request and what version 3 adds

Serves: [promise 4](../promises.md).
