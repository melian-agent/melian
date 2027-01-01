# A sandboxed command reaches no kernel keyring

For [issue #812](https://github.com/melian-agent/melian/issues/812), as [the decision](../decisions/2027-01-01-a-sandboxed-command-reaches-no-kernel-keyring.md) sets out.

- **Before,** a probe or a workspace command on Linux read a key that the process running Melian held. **After,** the kernel tells it that there are no keyrings.
- **The issue named the workspace alone.** Probes share the sandbox and had the same gap, so the fix is in `RuntimeSandbox`, which both start from.
- Two tests failed first, each printing the fake key: a probe's sandbox, and a workspace command. The second runs as an ordinary user alone, since no such workspace opens for root.
- `packages/pipeline/src/probe.ts` and `packages/pipeline/bin/bwrap-without-keyrings` guard trust. The second is a shell script, which the enumerator does not read. `probe-keyring.test.ts` reads its filter as the kernel does, for each architecture and at both ends of each range of calls.
- [The inventory](2027-01-01-issue-812-keyrings-mutants.json) of `probe.ts` holds 16 mutants: 15 killed, one equivalent. The script took 43 changes by hand, each of its 21 instructions removed and each with another value among them, and a test failed for every one.
- [Issue #1012](https://github.com/melian-agent/melian/issues/1012) has each round plant such a key before it holds a login. It waits for [pull request #984](https://github.com/melian-agent/melian/pull/984), which changes the same script.
