# Issue 1006: work starts from the leaves

For [issue #1006](https://github.com/melian-agent/melian/issues/1006). [The decision](../decisions/2027-01-01-work-starts-from-the-leaves.md) quotes the ruling and says what it gives up. Documents only.

- **One case, before and after.** A step needs a function that an open pull request adds. Before: the builder branches from that pull request and takes in each of its fixes. Now: the builder asks whether the two belong in one pull request, and if not, waits for the merge.
- **What went away:** the two bullets of `AGENTS.md` that told builders to stack. The text that replaces them is no longer.
- **What the first reviews changed.** A changed function counts as much as a new one. What makes two pieces dependent is the same code or rule, not the same file. A builder asks before it claims. The review of record found all three.
- **What stayed:** how to review a pull request whose base is another branch.
