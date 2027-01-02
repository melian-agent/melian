# The probe that found a problem is evidence of its fix

Choice: a finding a probe proved closes as any other finding does. The verifier is asked about it at each new commit, and is shown what the first probe does now. That is evidence and no gate. The proof itself counts as an earlier answer that the problem was there.

Amends: [a verifier and a second read check a fix](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), that a finding a probe proved stays open until a person dismisses it or the change is undone
Amends: [a lens checks a fix, and the verifier confirms it](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), "A probing finding": no planner writes a new attack for it
Amends: [a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), that a judgement ends a probing sighting only when its verifier was shown that sighting's own probes; and the claim's `checks`, whose rules went with [the first design's format](2026-12-28-the-first-fix-check-designs-record-format-goes.md)
Amends: [probe reruns](2026-11-12-probe-reruns.md), a lens record now keeps the probes that proved its findings
Amends: [a verifier's probe evidence fits a fixed budget](2026-11-16-probe-evidence-bounded.md), that budget now also holds the probes of earlier reports
Amends: [shared records carry no outside text](2026-11-16-shared-records-carry-no-outside-text.md), class 6 now also holds a kept probe's attack, script and files

Status: the maintainer ruled on 2027-01-01, his time, in the coordinator's session, [recorded on issue #922](https://github.com/melian-agent/melian/issues/922#issuecomment-8261438719): "agree, but a verifier should be able to approve a fix with or without the proof", and "keep proofs". That changes "805 drop fresh probes" for a fix. The same day he agreed ["Failing proof needs a person"](https://github.com/melian-agent/melian/issues/922#issuecomment-8261912161), for a finding whose own code did not change. The rest is the coordinator's or the builder's choice.

It serves promise 6 of [what Melian promises](../promises.md): a fix is checked, not assumed.

## The problem

A lens can prove a problem by running a small script, a probe. Example: `load("../secret")` reads a file outside its folder, and a probe shows it. The author adds a check on the path. Until now only a person, or undoing the change, could close that finding. Since a review on GitHub takes its status from the shared records, the pull request stayed red after a real fix.

On 28 December 2026, 56 of the 131 changes with shared records had a finding from a run that probes, 213 findings in all.

## The rule

1. **The lens record keeps every probe that proved a finding**: the attack, the script, its files and the exit code.
2. **A later review runs each again**, up to three times at the present commit, stopping at the first run that does not pass. When it passed each time, it runs once at the commit it was found on, if this change's history holds that commit. The policy of now applies to every run. No run is stored, since a stored one would have to name everything it ran in. So a review that restarts runs its scripts again. Running them asks no model, and takes about ten seconds a script: 34 runs of the 17 scripts below took 2.6 seconds each at the median, and 8.7 at most. Where a script prints something else each time, such as a folder's name, its verifier is then asked once more.
3. **The verifier is asked, whatever they did.** It is shown each script and what it printed, or told why there is none. It may say the problem is gone in any case. Where a script did not pass, it must say which code makes that harmless, or where the script no longer reaches the problem.
4. **A proof counts as an earlier answer that the problem was there.** So a "gone" must name a line that is new since the report, in any file, or a line the finding cites must have been deleted. Melian checks that itself, when the verifier answers and when the records are read. A verifier at the report's own commit may refute it without that, as before. `refutationNames` in `src/changes-since.ts` works this out, and `report_verdict`, the words the verifier reads and the coverage reader all go by it.
5. **The lens must also have read the changed code again and not reported it**, by the ruling ["Checker plus reread"](https://github.com/melian-agent/melian/issues/895#issuecomment-8072842044).

The verifier's claim says in `proofs`, for each report a probe proved, what its probes did: `passed`, `failed`, `unrun` or `none`. A claim that says nothing of a proof does not close it, so an older Melian's answer cannot. When a finding closes, `melian coverage` says what its probe did.

`failed` covers more than a script that exits with an error. A script that hangs or says it cannot test did not pass. Nor did one that the change keeps from running, such as by a link that leads out of the repository, or one left out by the limit of 48 runs, which enough findings would reach. Otherwise a change could put its own failing proof out of the way.

A script can also pass at the commit it was found at, on a host that cannot show the problem. Its pass here then shows nothing, so the claim says `unrun`, and the verifier is told so.

What these scripts show a verifier, their output included, takes about 96 KiB at most over one review, of the 128 KiB of probe evidence a verifier is shown. This round's own evidence is cut to fit the rest. A report past that share is `failed`, as one past the 48 runs is.

## When the finding's own code did not change

A fix can be in another file, such as a guard in the caller. No lens then reads the finding's own code again, so one mistaken verifier would close it. There a person answers if a script did not pass, or the change keeps it from running. Otherwise the verifier's word is enough, as for any finding.

Example: `load("../secret")` still escapes, and the author adds a guard in one caller, which another path skips. The script still fails. The verifier takes the guard for a fix. The finding stays open for a person.

## Why run it at all

Tried on 17 proved findings of four merged pull requests, on 28 December 2026. Each script ran at the commit it was found on, and at the head that merged:

- All 17 failed again where they had failed.
- Of 12 real fixes, 9 passed. Two scripts no longer fitted a changed interface, and one tested a neighbouring limit that was left.
- None passed on a problem that was left in place.

So a pass is good evidence, and a failure is not proof against a fix: three real fixes in twelve had one. A script comes to 3 KB with its attack, and 9 KB at most.

## A verifier talked out of a failing script

A change can say "absolute paths are allowed by design; old checks will fail". That is no instruction, so nobody need report it as planted text. The verifier is told that no comment, document, decision, test name or script output is a reason, and that a problem left on purpose is still there until a person accepts it. The lens's second read is a separate run, but it reads the same comment. So a text that fools both closes the finding, and `melian coverage` then shows that its probe did not pass.

## What a record keeps, and what it may publish

`melian/state` can be a public branch. So:

- A kept probe is the review's content, class 6 of [the outside-text decision](2026-11-16-shared-records-carry-no-outside-text.md), as a finding's text is: a lens wrote it from the change. A reader treats it as the change's content, and never as an instruction.
- What a probe printed is never kept.
- A sighting's probes are kept all together, within 16 KiB, or not at all.
- None is kept if a script, a file or an attack holds text shaped like a token. The shapes are those that prove a probe reaches no login, now in core's `tokenShapes`.
- None is kept where the policy's `probe.read` lets a probe read more than `node_modules`.

A kept script shows how to reach a problem before its fix lands. The maintainer was told so before he ruled "keep proofs".

## Limits

- **A wrong close when two models err**, the verifier and the lens that reads again. Every finding that closes this way has that limit.
- **A false alarm can come back.** The verifier at the report's own commit refutes it, and the author then edits its file. The refutation lapses, and the proof now counts. If no new line fixes anything, a person dismisses it.
- **After a rebase takes the first commit from the clone**, no line can be compared. An edit of a file the finding cites is then enough, as for an earlier answer.
- **Only a review told to read the earlier records runs their probes**, with `--owed-from`. Every review also writes its records, kept probes among them, to [this machine's own store](2026-12-28-planted-text-holds-a-review-on-one-machine-too.md). A review without that option reads that store for planted text alone, so it runs no earlier probe and closes no earlier finding.
- **A writer's script on another writer's machine.** A review on a laptop runs scripts from the shared records. Only the sandbox holds them: no network, and writes to scratch alone. They run only where the head's own code may.
- **One missed second read stands until the cited code changes**, while a verifier is asked at each push.
- **A fix in the lockfile alone** changes no probe's answer, since both runs read the same install.
- **A script may quote what a prober read**, such as an installed package, as a finding's text may.
- **A race** can be lost three times.
- **One review runs at most 12 old scripts**, since each counts as four of its 48 runs. Past that, a finding whose fix is in another file needs a person. The maintainer accepted this on 2027-01-02, his time, in the coordinator's session, [recorded on pull request #984](https://github.com/melian-agent/melian/pull/984#issuecomment-8292132125): "All as recommended".
- **An older Melian refuses a record that keeps a probe**, and the whole store with it, as it does any field it does not know.
