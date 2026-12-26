# FINDING-6. Findings merge structurally, never by verdict, never by chaining

Two reports of one defect merge into one finding. Only findings of one lifecycle status merge, so a dismissed one never joins a live one. In both passes below, the reports' lines overlap, no check reported both, no `ruleAliases` entry marks the rules `distinct`, and two catch-all reports never merge.

1. **By snippet.** Reports join with the same file, the same normalised snippet and the same occurrence.
2. **By hunk.** Groups made of lens reports alone join when every pair also shares a hunk of the change that caused both. A pre-existing finding never joins here.

Grouping, and the choice of who speaks, read the severity the lens reported, never a verdict. A merged defect resolves at its strictest report that no verifier refuted.

**Each claim is kept whole.** One report is the speaker, and its text is shown. It keeps its own claim. The strongest cause wins. The report that proved it adds its `cause` locations to the speaker's, ten in all, those that overlap the change first, marked `proves: true`. The finding is `affected` only through a location so marked. The other claims stay in `otherClaims`. Nothing is dropped, and nothing lowers.

**Dismissing one.** Naming a member's ID dismisses that report. Naming the speaker's ID takes the reports merged by snippet, not those merged by hunk.

**One judgement covers every report** of a merged defect. A claim closes the report it names even when it rests on more files than that report cites. It lapses for every report once any of those files changes.

Why: Lenses on Opus cite ranges of their own ([PR #130](https://github.com/melian-agent/melian/pull/130), precision 0.52 against 0.89), and a narrower report was sent to the verifier twice. Pairing one lens's explanation with another's proof made the verifier judge a claim nobody made.

Decided: step 27 with coordinator rulings ([PR #131](https://github.com/melian-agent/melian/pull/131)); catch-alls maintainer 2026-12-04 ([PR #659](https://github.com/melian-agent/melian/pull/659), option A); one judgement maintainer 2026-12-24 (cs), "792 one check covers both"; keeping claims whole not recorded

Serves: [promise 2, 3, 4, 19](../promises.md).
