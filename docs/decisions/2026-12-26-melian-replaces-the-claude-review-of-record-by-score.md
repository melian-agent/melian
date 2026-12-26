# EVAL-12. Melian replaces the Claude review of record by score, in one switch the maintainer makes

The review of record is the Claude review each of Melian's own pull requests gets.

**Window.** At least the ten most recent merged pull requests after [PR #659](https://github.com/melian-agent/melian/pull/659). It extends back one at a time, never past [#659](https://github.com/melian-agent/melian/issues/659), until it holds five valid findings of true P2 or worse. If it reaches [#659](https://github.com/melian-agent/melian/issues/659) without five, the rule waits for more merges. A missing record or a pending judgement blocks.

**What is measured.** Melian counts as one round on committed routes at the first reviewed head. Where the pull request changes how Melian reviews, its own build's round counts instead.

**Who judges.** A fresh agent rewrites every reviewer's findings into one neutral shape. Another judges them blind. It is neither the coordinator nor a builder in the window. Every finding in the window is judged, and no condition is read from a sample. The maintainer judges every finding rated P1 or worse. He checks a fifth of the rest, at least ten, taken in order of the SHA-256 of merge commit then finding ID. If he disagrees with one judgement in that check, he judges all of that pull request's findings.

**Score.** P0 weighs 27, P1 9, P2 3 and P3 1.

- A valid finding earns the lesser of its claimed and its true weight. An over-claim costs half the gap.
- Style breaches and out-of-scope findings score zero.
- Noise costs half its claimed weight. It costs at least 1 when it needed acknowledgement, all of its weight when it blocked, and a quarter when it was refuted yet printed.
- A duplicate costs 0.1 when advisory, else 0.5.
- For a build measured on itself, and for a reviewer whose findings carry no resolution, noise costs half and a duplicate 0.5, always.

**Conditions.** All must hold:

- its total score is at least the review of record's;
- so is its score on findings of P2 and worse;
- so is its score on 7 of every 10 pull requests;
- it missed no valid, in-scope finding of true P0 or P1 that the review of record raised;
- no round at a first head blocks on noise (`policy-change-review` aside) or reads not reviewed;
- the review of record has at least five valid findings.

**Limits he accepted.** The agents that rewrite and judge read text the author controls, so a comment in the code could steer them. And a pull request that changes how Melian reviews is measured on its own build, which earns credit for every valid finding it prints.

**The switch.** Meeting the rule makes Melian eligible and changes nothing by itself. When the maintainer makes the switch, Melian becomes the review of record for every pull request at once, except those touching `packages/`, `.melian/`, review workflows, their scripts or `melian.yaml`.

The score waits for the severity scale ([issue #691](https://github.com/melian-agent/melian/issues/691)). Until then the conditions of 2026-12-04 stand: 0.75 overlap with the review of record and Codex together, and no missed P2 or worse.

Why: Overlap scored Melian at 0.31 on five held-out pull requests, though it found as many real defects as Opus.

Decided: maintainer 2026-12-04 ("1. yes 2. one switch when met", "agree with both fixes") and 2026-12-06 ("716 rule as written"), both (cs), adopting the coordinator's weights and conditions; the two limits above stand by that ruling

State: decided, not built; it waits for [issue #691](https://github.com/melian-agent/melian/issues/691)

Serves: [promise 18](../promises.md).
