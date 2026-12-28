# A fix is checked by the probe that found the problem

Choice: a finding a probe proved closes as any other finding does, and only once every probe that proved it has been run again, exactly as it was, and passes.

Amends: [a verifier and a second read check a fix](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), that a finding a probe proved stays open until a person dismisses it or the change is undone
Amends: [a lens checks a fix, and the verifier confirms it](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), "A probing finding": no planner writes a new attack for it
Amends: [a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), how a claim closes a probing sighting; and the claim's `checks`, whose rules went with [the first design's format](2026-12-28-the-first-fix-check-designs-record-format-goes.md)
Amends: [probe reruns](2026-11-12-probe-reruns.md), a lens record now keeps the probes that proved its findings

Status: STATUS

It serves promise 6 of [what Melian promises](../promises.md): a fix is checked, not assumed.

## The problem

A lens can prove a problem by running a small script, a probe. Example: `load("../secret")` reads a file outside its folder, and a probe shows it. The author adds a check on the path. Until now nothing could close that finding but a person or undoing the change. The verifier runs no code, and a lens that says nothing has run nothing for this finding. Since a review on GitHub takes its status from the shared records, the pull request stayed red after a real fix.

On 28 December 2026, 56 of the 131 changes with shared records had a finding from a run that probes, 213 findings in all.

## Why the first probe, and not a new one

The maintainer ruled on 2026-12-20, "805 drop fresh probes", that only a probe aimed at that very finding may judge it. The one that found it is aimed at it by definition, and running it asks no model.

Tried on 17 proved findings of four merged pull requests, on 28 December 2026. Each script ran at the commit it was found on, and at the head that merged:

- All 17 failed again where they had failed.
- Of 12 real fixes, 9 passed. Two scripts no longer fitted a changed interface, and one tested a neighbouring limit that was left.
- None passed on a problem that was left in place.

A script comes to 3 KB with its attack, and 9 KB at most.

## The rule

1. **The lens record keeps every probe that proved a finding**: the attack, the script, its files and the exit code. Two attacks can prove one finding, such as `../` and a symlink. Were one kept, fixing it would close both.
2. **A later review runs each again**, when the finding is still open and the code it cites has changed. It runs three times at the present commit, and once at the commit it was found on, under the policy of now. It must pass each time here, and fail there with the exit code it had.
3. **The verifier is asked only then**, and is shown each script and what it printed at both commits. It is told that a pass is no proof. To say the problem is gone it must name a line that is new since the report, unless a line the report cites was deleted.
4. **The lens must also read the code again and not report it**, as for every finding, by the ruling ["Checker plus reread"](https://github.com/melian-agent/melian/issues/895#issuecomment-8072842044).

The verifier's claim names in `reran` the exact report whose probes it was shown, by record and hash. So a claim never answers for another report of the same finding, and an altered script, which makes another record, answers for nothing.

Running at the first commit shows that the probe can still see the problem on this machine. A Linux script that passes on a Mac for another reason fails that test.

Three passes are for a script that tries to win a race. One of the 17 hit its race in 24 of 500 tries.

## When it stays open

The review says why, and asks no model:

- a probe still fails here, does not run to an end, or cannot run on this code;
- it did not fail at the first commit as it did;
- probes may not run here, or this review already ran 48.

These wait for a person, as before: a finding whose record keeps no probe, one whose cited code is as it was, and one whose commit this change's history does not hold, as after a rebase.

Code that is as it was gets no rerun because no lens would read it again, so one of the three looks would be missing. A commit from outside the history is not run, since nobody vouched for its code.

## What a record keeps, and what it may publish

`melian/state` can be a public branch. So:

- What a probe printed is never kept.
- A sighting's probes are kept all together, within 16 KiB, or not at all.
- None is kept if a script, a file or an attack holds text shaped like a token. The shapes are those that prove a probe reaches no login, now in core's `tokenShapes`.
- None is kept where the policy's `probe.read` lets a probe read more than `node_modules`.

A kept script shows how to reach a problem before its fix lands. The finding beside it already says so in words.

## Limits

- **A wrong close when two models err.** A script can pass because an unrelated change broke it and it took the error for a refusal. Two of the 17 did, when tried. If the verifier misses that and the lens then misses the problem, the finding closes. Every finding that closes this way has that limit.
- **A writer's script on another writer's machine.** A review on a laptop runs scripts from the shared records. Only the sandbox holds them: no network, and writes to scratch alone. They run only where the head's own code may.
- **A fix in the lockfile alone** changes no probe's answer, since both runs read the same install.
- **A script may quote what a prober read**, such as an installed package, as a finding's text may.
- **A rare race** can still be lost three times.
- **An older Melian refuses a record that keeps a probe**, and the whole store with it, as it does any field it does not know.
