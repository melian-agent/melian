# A sandboxed command reaches no kernel keyring

For [issue #812](https://github.com/melian-agent/melian/issues/812), as [the decision](../decisions/2027-01-01-a-sandboxed-command-reaches-no-kernel-keyring.md) sets out.

- **Before,** a probe or a workspace command on Linux read a key that the process running Melian held. **After,** the kernel tells it that there are no keyrings.
- **The issue named the workspace alone.** Probes share the sandbox and had the same gap, so the fix is in `RuntimeSandbox`, which both start from.
- Two tests failed first, each printing the fake key: a probe's sandbox, and a workspace command. The second runs as an ordinary user alone, since no such workspace opens for root.
- `packages/pipeline/src/probe.ts` and `packages/pipeline/bin/bwrap-without-keyrings` guard trust. The second is a shell script, which the enumerator does not read. `probe-keyring.test.ts` reads its filter as the kernel does, for each architecture and at both ends of each range of calls.
- [The inventory](2027-01-01-issue-812-keyrings-mutants.json) of `probe.ts` and `scripts/code-hashes.mjs` holds 31 mutants: 30 killed, one equivalent. The second decides what a key matches. The script took 45 changes by hand, each of its 21 instructions removed and each with another value among them, and a test failed for every one. All ran at 6fb7244e4.
- [Issue #1012](https://github.com/melian-agent/melian/issues/1012) has each round plant such a key before it holds a login. It waits for [pull request #984](https://github.com/melian-agent/melian/pull/984), which changes the same script.

## The first reviews

Four reviews read d93818d0f. None got past the filter. One commit answers each fault they found:

- **The script took descriptor 9, which sandbox-runtime may hold the mounts open on.** The shell now picks a free one. A test hands the mounts over as sandbox-runtime does. The case as a whole already failed on `main`, before the script is reached: [issue #1016](https://github.com/melian-agent/melian/issues/1016).
- **A change to the script alone moved no code version,** so an old probing run could have been reused. It is the first of the four failures in [the identity guideline](../guidelines/identity.md): an input that the key does not hold. The script's hash is now recorded with the modules.
- **No test saw whether the package ships the script.** One now reads npm's own listing, with the file's mode.
- **A folder passed for the script.** It must now be a file.

The round of those fixes, at 1b8bdda0b, found that no test held the rule in `.gitattributes` that keeps the script's line endings. The checkout test now holds a script too, and fails without the rule.

The round after `main` was merged in, at 595356c35, read the script again and found two more:

- **A startup file could run on the host, outside any sandbox,** with Melian's own environment in reach. Bash reads the file that `BASH_ENV` names, so someone had to have set that already. The script now runs under `bash -p`.
- **A second sandbox that named another script ran under the first's.** The two share one manager. It is now refused. Only tests name a script.

The round of those two, at 4caa33b72, found the code sound and two gaps in their tests. One ran the script on a Mac, whose bash is too old for it, and runs on Linux alone now. One did not see which script sandbox-runtime is given, and does now.
