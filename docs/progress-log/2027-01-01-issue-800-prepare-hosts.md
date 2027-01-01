# Prepare on Linux reaches the hosts a base names

For [issue #800](https://github.com/melian-agent/melian/issues/800), as [the decision](../decisions/2027-01-01-prepare-on-linux-reaches-the-hosts-a-base-names.md) sets out.

- **Before,** no Linux workspace opened for a recipe with prepare commands. **After,** one opens where the base's `workspace.hosts` names what prepare may reach.
- **Checked by hand, in a cloud session:** a prepare of `npm install` fetched its package with `registry.npmjs.org` alone named. The change's own `postinstall` could not reach another site. A later command used the package and reached nothing. That session's network has a certificate of its own, so the command needed `NODE_USE_SYSTEM_CA=1`.
- `Workspace.availability` asked an adapter twice whether a workspace opens. The Linux one serves a single workspace, so the second answer was no for every recipe with prepare commands. It now asks `unprepared`, once.
- The real-sandbox tests use `localhost`, which the policy's key refuses, as the one name that leads to a listener of their own. They hand it to the adapter, below the key.
- [The inventory](2027-01-01-issue-800-prepare-hosts-mutants.json) of `config.ts`, `probe.ts` and `workspace.ts` holds 66 mutants, all killed. `sandbox-workspace.ts` sends signals, so the enumerator leaves it out. It took 41 changes by hand, against its stand-in tests alone, and a test failed for each. So did 13 changes to the pattern and the limits of a host's name, which the enumerator does not change. Two of those first survived: a host of one label, and a name one character too long, which the test had got wrong.

## The first reviews

Four reviews read daebb3252. None reached past the named hosts. One commit or two answers each fault:

- **A named host that never answers hung Melian,** and every later probe in its process. The review of record alone found it. Its connections are now ended before the sandbox closes, which took 3 ms where it had waited without end.
- **A result prepared through a proxy had the key of one prepared without.** This is a missing input, the first of the four failures in [the identity guideline](../guidelines/identity.md). The first fix put the proxy in `reach`. The next round found that `NO_PROXY` and the time it is read were missing too, so nothing is kept behind a proxy now.
- **Closing prepare left a command of it running.** Melian ends each command first, so nothing met it. The close now ends them.
- **The text said that a command which outlives its kills reaches nothing.** A connection it already holds stays open. The text now says so.
- Three gaps in tests, and a decision that still named this issue for Docker.

## The round of the proxy rule

It blocked, at 6f2b05dd3. Seven reports said that a second workspace could borrow the first one's hosts, by reading its files. That was to be [issue #813](https://github.com/melian-agent/melian/issues/813)'s own pull request. But this change is what gave the gap a network, so its fix is here. Three real-sandbox tests failed first: a command that borrows a live ID, two installs at once, and a temporary folder that is a link.

The round after that, at 227a39525, raised the kept result again, in a dozen forms: when the proxy is read, which session read it, and what the host's folders hold. It was the third round on that one class. So no result is kept under sandbox-runtime now, and `keeps` is a constant there. One more test was missing: that showing a command the proxy's socket takes no denial away. And should the temporary folder be a link that moves between the check and a command, both places are hidden.
