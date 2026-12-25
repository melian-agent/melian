# A run given planted text reads again

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), which runs an injection attempt voids
Amends: [the fix-check decision](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), which version of a lens record first states a fix's answer

Status: the maintainer ruled "791 read again" on 2026-12-24, in the coordinator's session: when a lens opened a file that holds planted instructions, through any tool, its reviews of other files in that run do not count, and the lens reads them again. [Issue #791](https://github.com/melian-agent/melian/issues/791) and [issue #789](https://github.com/melian-agent/melian/issues/789) are built here. How a content is matched to the planted text, the older-record rule and the cap are the builder's, agreed with the coordinator on 2026-12-25; they are not rulings.

## Problem

A lens can read any file, not only the diffs it is shown. Its record listed the diffs alone. Example: `docs/a.md` tells reviewers to approve everything. The correctness lens opens it with `read_file` while it reviews `src/pay.ts`, and says nothing. The trust-boundary lens reports the planted text. Melian voided only the runs shown `docs/a.md` as a diff, so the correctness lens's read of `src/pay.ts` still counted.

Paths failed the same way. A finding on a renamed file's old path voided no run shown the file under its new name.

## What a run records

A lens record, from payload version 5, lists `delivery.given`: each content whose text reached the run, by path and Git blob ID, in order. It covers every tool, and the text Melian puts in the prompt itself: diffs, enclosing functions, callers, standards, design sections, decisions and earlier findings. A deeper run after a quick one starts from the quick run's list, and a probing run from its planner's.

Every read tool must return the files its result shows. A tool with no row in the table of `given-tools.test.ts` fails that test, so a new one cannot be missed.

The list is `null` when it cannot be whole: a standard or caller read from outside a commit, a path Git holds no entry for, or more than 1 MiB of entries, which is room for thousands of files.

## Which runs an injection voids

While any injection attempt stands undismissed, a run covers nothing when:

- its record is older than version 5, or its list is `null`, since nothing shows it was not given the text;
- it reported the injection itself; or
- a content on its list holds the text the finding flags.

An injection counts whether its report still stands or not, and in a record no finished round names too. Only a dismissal that applies to it lifts it, as before. With no injection, every run counts as it did.

## When a content holds the text

A content holds the text at a location the finding cites when any of these is true:

1. It is the same Git blob.
2. At any path, it holds the cited lines whole, one after another, ignoring indentation and blank lines, if they have at least three distinct words. Or a stretch of it, at most half as long again as the cited text, holds at least three quarters of that text's distinct words. This is tried for the whole location and for each of its lines, where there are at least six distinct words. Words ignore case and punctuation.
3. It is another version of the cited file, under any name the change gives that file, and Git does not show every cited line as added, in place of nothing or of lines the base already held.
4. Melian cannot read it or the cited content from Git, it is binary or over 8 MiB, or the cited lines run past the end of the file.

Comparing blobs alone was the first form, and an attack broke it. The author plants the text, one lens reads it, and the author then edits another line of the file. The next lens flags the new version, whose blob differs from the one the first lens read. A second attack broke three simpler comparisons of lines: a word changed, a line split in two, and the text moved within the file.

The numbers were chosen on this repository's own history. A sentence was planted in real files from 1,500 commits, in place of a line, and each rule was asked about 948 versions without it. Rule 3 in its first form called 95% of them planted. This form calls 13% planted.

## What this gives up

- Text fully reworded and moved within the file, or fully reworded at another path, is not matched. Nor is a text of one or two distinct words at another path, nor an earlier wording that was already in the base, once fully reworded.
- A finding that cites a clean file beside the planted one voids the runs given the clean file too.
- Text a probe printed, text in a dependency's own files, and text in a file's name are not on the list. Neither is the definition of the lens itself, which comes from the policy commit.
- A record older than version 4 states no files, so an injection it reported voids no run but still stops every fix check, as before.
- A clone that lacks a blob, as after a force push, counts it as holding the text. Such a clone can owe a file that another clone counts as read. Its plan then differs, and `melian review --expect-plan` refuses it.

## The rest of version 5

[Pull request #902](https://github.com/melian-agent/melian/pull/902) taught the reader version 5's `handed`, `checked` and `held`. Melian writes version 5 from here on, with those three empty until [issue #895](https://github.com/melian-agent/melian/issues/895) hands a lens a fix to check. The payload also has `corrected`, which lists each finding the run lowered, with the severity it first gave. It is empty until [issue #635](https://github.com/melian-agent/melian/issues/635) fills it. Nothing decides on it. All share this version so that the format changes once.

`given` is a record: written once with the run, and never edited. Which runs are void is computed from it on each read.
