# TRUST-19. A probe runs host Node and git and resolves workspace imports

A probe can import the repository's own packages by name. For that, the base's `probe.conditions` go into `NODE_OPTIONS` as `--conditions=`. It takes at most 16, each at most 100 characters of a fixed set. The probe's folder also links `node_modules` to the tree's.

On macOS a probe may also read what git needs: its `<scratch>/git` directory, the one git program, git's exec path, `share/git-core`, and the system git configuration if it exists. If it does not, Melian sets `GIT_CONFIG_NOSYSTEM=1`.

The probing key holds the kind and version of the host's programs, not their files. If probes turn out to need a third missing input, that is a design question for the maintainer.

Why: Imports by package name failed, and git on macOS died on `/etc/gitconfig`.

Decided: builder ([issue #644](https://github.com/melian-agent/melian/issues/644)); maintainer accepted the macOS read list 2026-11-22 ([PR #646](https://github.com/melian-agent/melian/pull/646)) and the two-lookup gap 2026-11-27 ([issue #653](https://github.com/melian-agent/melian/issues/653)); git script coordinator 2026-12-06 ([issue #726](https://github.com/melian-agent/melian/issues/726))

Serves: [promise 17, 18](../promises.md).
