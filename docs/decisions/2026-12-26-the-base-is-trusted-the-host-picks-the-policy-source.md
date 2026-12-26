# TRUST-1. The base is trusted; the host picks the policy source

The host picks the revision that policy is read from. The head never does. A pull request reads policy and standards from its base. A local range does too, unless its head is the commit checked out. It reads them at the commit the base it names was at when the range was resolved, never at the merge base, and refuses a base it cannot read. With the head checked out, policy comes from the working tree, and standards come from the head commit, as untrusted text ([TRUST-2](2026-12-26-head-text-enters-prompts-only-inside-boundaries.md)). Even then the named base decides whether shared records count, and the policy a coverage answer reads. Comments on a pull request are untrusted.

A base or head name that several refs share is refused, so a pushed tag named `main` cannot stand in for the branch. Where only a tag has the name, as in a clone with no local `main`, it is still read.

**Still read at the merge base ([issue #932](https://github.com/melian-agent/melian/issues/932)).** For a range whose head is checked out: Enola's rules, the probe settings, and the `trust.writers` that lets probes run. For every review: the Stryker configuration behind a lens's `list_mutants` tool.

Why: A head must not rewrite the policy or prompts of its own review. A merge base can be a commit the change made, once the base has merged an earlier part of it. One such range passed after running no check ([issue #913](https://github.com/melian-agent/melian/issues/913)).

Decided: which commit of the base a range reads, and refusing a shared name, coordinator 2026-12-25, [issue #913](https://github.com/melian-agent/melian/issues/913), not a ruling; the rest not recorded

Serves: [promise 15, 16](../promises.md).
