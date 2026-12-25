# Issue 880, second fix pass: one measure of a workspace's size

For [issue #880](https://github.com/melian-agent/melian/issues/880) on [pull request #933](https://github.com/melian-agent/melian/pull/933), after a review of the first fix pass's range, `bbc13440d...4139810f1`. It raised ten findings: a notice for the maintainer to read a changed file, and nine advisories, one of which its verifier refuted.

- **One measure of size.** A command was held to a size that counts a file of many links once, and the copy after it to one that counts each link. A prepare could pass its limit and its copy be refused. Both now count each link.
- **The record store's decision** says what the code now does there: a process that is only a zombie counts as gone. A test of the store holds it.
- **Tests that held nothing, or not everywhere:** a head's temporary repository is looked for where it is now made; the kernel check's folder stays while its container may run; an entry that is not this user's stays beside one that is, as any user, so CI runs it; and a refusal no longer rests on an empty folder taking blocks, which not every filesystem gives it.
- **The first pass's log** gives the failing runs it had left out.

Left: the real Docker test no longer asserts that a dead Melian's container is still there before the next open. Any other Melian on the host may have swept it by then, and the assertion failed at random for that reason.

## Mutants

[The inventory](2026-12-25-issue-880-fix-pass-two-mutants.json) covers `b1b20d802...9031a8ec2`: one mutant, killed by its named test alone, which passes unmutated. Five more were run by hand, each putting a fault back: the measure without its links, the head's repository left in place, the check folder open to removal, the two entries judged together, and a zombie judged alive. Each failed its test.
