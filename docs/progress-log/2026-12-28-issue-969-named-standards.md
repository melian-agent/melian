# A lens names the standards it looks up

For [issue #969](https://github.com/melian-agent/melian/issues/969) and [issue #957](https://github.com/melian-agent/melian/issues/957), as [the decision](../decisions/2026-12-28-a-lens-names-standards-it-looks-up.md) sets out.

- Core: `standards: { name: [...] }` in a lens's file, `splitStandard` and `readNamedStandard`, and the list of names in the lens's instructions. Core takes `mdast-util-from-markdown` and `mdast-util-to-string`, which the lockfile already held for `packages/decisions`.
- Pipeline: the `read_standards` tool, the names and hashes in the lens request, the names alone in the policy digest, and `policy` in the account, at payload version 5. `test/fixtures/account-v4/`, recorded by main at `2bf96ecc6`, reopens version 4.
- `melian doctor` has a `lookups` line.
- Melian's own conventions lens names the guidelines and four sections of `AGENTS.md`. A test fails when one of those headings is renamed.
- Two rules about where a test runs are now in Validation in `AGENTS.md`.

## One case, before and after

`main` edits a line of `docs/guidelines/pipeline.md`, which the conventions lens has already read a pull request under.

- **Before,** the lens carried that file. Its policy digest changed, so it read every file of `packages/pipeline` in that pull request again.
- **After,** the lens looks it up, so the files stay read. An edit to the Code section of `AGENTS.md`, which it carries, still makes it read them again.

`splitStandard` in core alone decides what is carried and what is looked up. The instructions, the lens request, the policy digest, `read_standards` and `melian doctor` all take its answer. The input that would show two of them disagree is a heading renamed on `main`: the lens then carries that section again, so the digest must hold its text and not its name. `named-standards.test.ts` holds both. What went away is the 160,000 tokens of rules the lens carried for an average change.

## The first reviews

The four first reviews of [pull request #985](https://github.com/melian-agent/melian/pull/985) read `bb51ebbd0`. Each fix has a test that failed first.

- **A heading a file has twice hid a rule.** Both sections left the prompt under one name, and the lookup gave the first alone. Such a section is carried now. Every reviewer found it.
- **Each changed file split every standard again.** 200 files took 25 seconds by the review of record's measure. One set of standards now splits a file once, and the same 200 take under one.
- **The lens was told that the change cannot edit what it looks up,** in reviews where it can. It is told which it is.
- **The relay took an account that named any commit as its rules'.** It takes the approved base alone, or none.
- **`melian doctor` missed a lens in a folder with no standards of its own.**

## Mutation proof

[The inventory](2026-12-28-issue-969-named-standards-mutants.json) covers `92e13d5e0...` to the head it names. 323 mutants owe a claim: 315 are killed by a named test that passes unmutated, and 8 are equivalent, each with its reason. 317 ran at `d54bc43ac` and six at the commit after it, which changes tests alone. One mutant, `??` for `&&` in `lens.ts`, is a syntax error as the instrumenter writes it, so it ran with parentheses around it.

`round-account.ts` and `recorded-round.ts` change types alone and owe none.

[The inventory of the first reviews' fixes](2026-12-31-issue-969-first-reviews-mutants.json) holds 54 mutants, all killed. 53 fell at `ca89b335e`. The last showed that no test held which file had imported a split standard, and the commit after it adds one.

## The reviews of `ef119428e`

The own-build round's design and probing reviewers ran, once a withdrawn model no longer failed them, and then a round on GitHub. Each fix has a test that failed first.

- **One class came back three times:** text left the prompt under a name that could not fetch it. First a heading held twice, then a file with `#` in its path that shared a section's name, then a name too long for a tool call. So the rule is now one, in `splitStandard`: text leaves only under a name that is sure to give it back. It covers a fourth case that no reviewer raised, two names that print alike.
- **A standards file of nothing but headings took 53 seconds to split.** It takes under two.
- **The list of standards to look up was in no bound.** It counts against the bound on carried text now, and a long title is cut.
- **A lens that could not read a standard still stood for later reviews.** Its run is marked unread, as for a dependency. That mark is not in the shared records, for either.
- **A refused name reached the terminal as it was written.** It is escaped.
- **The list sat outside the section that the conventions lens is told holds its only rules.** It is inside.

[The inventory of those fixes](2026-12-31-issue-969-second-reviews-mutants.json) holds 76 mutants: 74 killed, two equivalent. One of the 74 survived first, and showed that no test held a named section inside the first one named.

## The round on `7c624d45b`

It found a fourth form of the class: a line over 48 KiB, whose end no lookup gave. The coordinator chose the authority that ends the class. The lookup itself is asked before a text leaves the prompt, and the conditions of the three fixes before it are gone.

- **Before,** a guideline with one line of 60 KB left the prompt, and its last sentence was nowhere. **After,** it is carried.
- **Who owns the rule:** `listedAs` and `pageOf` in core. `read_standards` serves by them, and `splitStandard` asks them.
- **A review passed though a lens could not read a guideline.** Its check ends incomplete now, here and in the shared records.
- **The list of names could pass its bound alone.** It has one of its own.
- **A lens that extends another inherits its list.** The code did, and no test said so.

[The inventory](2026-12-31-issue-969-lookup-decides-mutants.json) holds 214 mutants: 211 killed, three equivalent. One of the 211 makes the paging loop endless, and its named test hung alone. The first pass left 20 alive: most needed another test file, and the rest are why `standards-lookup.test.ts` and the cases committed with it are here.

## The round on `2683a4f8b`

It found no fifth form of the class. Two of its findings are fixed, each by a test that failed first.

- **A section's lines were numbered from its own heading.** **Before,** `AGENTS.md#Learnings` showed as line 1. **After,** it shows as line 329, where the file has it, and a finding can cite it. `readNamedStandard` gives the line with the text, so both come from one read.
- **A title cut inside a letter of two units stopped the review,** since no request key may hold half a letter.
- Three tests were missing: the marking of names and search results as data, a named text that changes in the working tree, and flat sections that a lens names.
- A finding that the list of names has no bound was wrong. Its example, 2,000 files of 600-letter paths, lists 107, carries what fits, and says that it left out 869.

[The inventory](2026-12-31-issue-969-line-numbers-mutants.json) holds 56 mutants, all killed. Two were alive in the first pass, and the commit after it adds a case for each.
