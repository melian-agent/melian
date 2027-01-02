# A type check on other packages blocks nothing

For [issue #680](https://github.com/melian-agent/melian/issues/680). [The decision](../decisions/2027-01-02-a-type-check-on-other-packages-blocks-nothing.md) gives the rule and what it gives up.

- **One case, before and after.** A change adds `tar` to the lockfile and imports it, and the review runs where there is no `tar`. Before: a blocking error at each import, and one at each line that uses it, that no commit could fix. Now: each is an advisory, and a finding on the lockfile says that tsc read the wrong packages and that CI decides.
- **A lockfile of Yarn, pnpm or Bun, or a shrinkwrap, now draws the policy notice** that `package-lock.json` drew.
- **A first form was built and taken out.** It let pass a missing module alone, for npm alone, in 283 lines of source. Each round of review found more cases it had to tell apart. This one has 132.
- **Mutants:** 75, in [the inventory](2027-01-02-issue-680-other-packages-mutants.json), each run by hand against its one named test, which passed unmutated first. 74 are killed and 1 is equivalent.
- **By hand too:** eleven mutants of the new lines in `static.ts`, which the lister leaves out since that file sends signals, and one each in `checks.ts` and `mutation-static.ts`, where it finds none. Each fails its named test. They showed that the first tests ran with nothing installed, so the lockfiles decided nothing in them.
