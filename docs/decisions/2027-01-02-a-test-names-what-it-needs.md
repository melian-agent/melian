# A test names what it needs, and a run that lacks it exits 125

Status: chosen by the builder for [issue #952](https://github.com/melian-agent/melian/issues/952), and agreed by the coordinator.

Problem: reviewers run our tests where some of them cannot work, and report the failures as defects. In a probe 588 of our tests failed on a sound `main`, and in a workspace 102. [Half of the first number](2027-01-02-the-release-window-has-a-committed-copy.md) had one cause and is gone. The rest need something such a place cannot give.

Example: a change adds a test that reads this repository's history. A reviewer runs it in a probe. A probe holds the files and no `.git`, so the test fails there, and the round blocks the merge.

Skipping alone is no answer. Vitest exits 0 when it skips, and a reviewer reads 0 as "the attack failed, so the code is sound". Ten of our test files already did that where no sandbox could start.

Choice: a test that needs something a sandbox can lack names it with a Vitest tag, such as `needs-git-checkout`. `test-needs.ts` holds the one table of needs: each has a name, what it is, and a check.

- A check looks for the thing itself, never for a sandbox, so it holds for a place we have not met.
- Where the thing is missing, the test is skipped. When the run was asked for files, lines, names or tags, it says why and exits 125, which a reviewer reads as showing nothing.
- A run that skips one test and passes the rest exits 125 too. That is the safe side. The way out is to name the other test with `-t`, and then the exit code is that test's own.
- Vitest alone knows which tests a run was asked for. So `test-needs-runner.ts` skips a test only after Vitest has applied every filter, and records the skip and its need there. The report counts those records and guesses nothing from the filters. No setup of a group or file runs when all its tests are skipped.
- A real failure exits 1, whatever else was skipped.
- A run of the whole suite says why and keeps the exit code of the tests that ran. `npm run check` is such a run, and it must pass on a machine with no sandbox, as it did before.
- `test-needs.ts` and its runner set the code a run exits with, in CI too. So a change to either needs a person's read, as a change to `vitest.config.ts` does: `melian.yaml` names them.
- In CI every need counts as met, so a test that lacks one fails. Nothing is hidden there. No sandbox of Melian's passes `CI` on to a command.
- `needs-sandbox` has no check in the table. Only starting a sandbox shows whether one starts, and the files that need one do that themselves and pass the answer on with `unmet`.

A tag may sit on a group when most of its tests share the need. That skips a few that would have passed.

What it gives up: nothing makes a new test name its need. One that forgets costs one false finding, as today. The coordinator chose to add a check for that only once it happens.

Against:

- Skipping through the tag's own `skip`, as the first version did. Vitest applies it before the filters, so a skipped test looks the same as one nobody asked for. The report then had to guess from the filters, and with any tag filter a missing need read as a pass.
- A hook before each test that skips it. A group's own setup runs before such a hook, and would fail for the thing that is missing.
- Exiting 125 whenever a test fails in a sandbox. It would hide the real defects that reviewers find by running our tests.
- Naming the files in our reviewer's instructions. It relies on the model, and a new test is not on the list.
- Loosening what a sandbox refuses. Each refusal is a guard.
