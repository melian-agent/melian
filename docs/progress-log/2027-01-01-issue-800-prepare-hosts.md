# Prepare on Linux reaches the hosts a base names

For [issue #800](https://github.com/melian-agent/melian/issues/800), as [the decision](../decisions/2027-01-01-prepare-on-linux-reaches-the-hosts-a-base-names.md) sets out.

- **Before,** no Linux workspace opened for a recipe with prepare commands. **After,** one opens where the base's `workspace.hosts` names what prepare may reach.
- **Checked by hand, in a cloud session:** a prepare of `npm install` fetched its package with `registry.npmjs.org` alone named. The change's own `postinstall` could not reach another site. A later command used the package and reached nothing. That session's network has a certificate of its own, so the command needed `NODE_USE_SYSTEM_CA=1`.
- `Workspace.availability` asked an adapter twice whether a workspace opens. The Linux one serves a single workspace, so the second answer was no for every recipe with prepare commands. It now asks `unprepared`, once.
- The real-sandbox tests use `localhost`, which the policy's key refuses, as the one name that leads to a listener of their own. They hand it to the adapter, below the key.
- [The inventory](2027-01-01-issue-800-prepare-hosts-mutants.json) of `config.ts`, `probe.ts` and `workspace.ts` holds 25 mutants, all killed. `sandbox-workspace.ts` sends signals, so the enumerator leaves it out. It took 25 changes by hand, against its stand-in tests alone, and a test failed for each. So did 13 changes to the pattern and the limits of a host's name, which the enumerator does not change. Two of those first survived: a host of one label, and a name one character too long, which the test had got wrong.
