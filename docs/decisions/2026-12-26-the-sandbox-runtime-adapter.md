# TRUST-27. The sandbox-runtime adapter: a read-only host with secrets denied

This is the fallback on Linux. Each command runs under sandbox-runtime inside `unshare --user --map-current-user --ipc`. The root is read-only, there is no network, and there is no process or memory limit. The home directory is denied. The base's `workspace.read` may reopen up to 32 absolute or `~/` directories. The adapter is unavailable when Melian runs as root. Melian never turns on sandbox-runtime's weaker nested mode, so a command sees no other process. Where the full mode cannot run, no workspace opens.

**No policy can open a listed secret.** The maintainer's rule is that no policy can open any secret. A list of names cannot fully meet that, and the limits below say where it falls short. Melian denies these, by literal path and by every spelling that names it:

- the checkout and its git directory;
- each toolchain's logins, tokens, histories and keychains in `listedUnderHome`, wherever a listed variable moves them;
- the configuration files npm's own loader names, read from an empty project, never the checkout.

**Opened directories.** Melian resolves and walks each one, following no link, at most 100,000 entries. It refuses the directory when any of these holds:

- it holds a listed path, or lies at or under one;
- an entry has a listed name in any letter case, outside the written `genericNames`;
- it holds a hard link to a listed file;
- a name cannot be read as UTF-8 (it holds U+FFFD).

**Writes** reach only the copy and the scratch directory. `/tmp/claude` is denied. sandbox-runtime makes some convenience directories writable, such as `~/.npm/_logs` and `~/.claude/debug`. Melian asks its `getDefaultWritePaths` which, and denies reading each, whether or not it exists.

**Environment.** Melian's `PATH` and `LANG`, and a scratch `HOME` and `TMPDIR`. Prepare commands open no workspace until [issue #800](https://github.com/melian-agent/melian/issues/800) lets a repository name the hosts prepare may reach.

**Named limits:**

- the host outside the home directory is readable, including other workspaces under `/tmp` and FIFOs;
- a secret at a path or in a tool the list does not name, such as `/opt/project/.git`;
- generic names inside an opened directory;
- the scratch directory does not count against the size limit ([issue #815](https://github.com/melian-agent/melian/issues/815)). The floor on free disk space ends a command that fills it, where both share a disk;
- the session keyring ([issue #812](https://github.com/melian-agent/melian/issues/812));
- links to a listed credential's target ([issue #856](https://github.com/melian-agent/melian/issues/856));
- files made after the walk;
- letter case beyond simple lower case;
- the host's `PATH` picks which programs run ([issue #820](https://github.com/melian-agent/melian/issues/820));
- a pnpm store linked into the checkout is refused.

This sandbox keeps its list of denied places, for trusted code only. Hiding everything by default waits until someone needs a setup without Docker ([issue #830](https://github.com/melian-agent/melian/issues/830)).

Why: GitHub's Linux runners have no Apple `container`.

Decided: maintainer 2026-12-12, 2026-12-13, 2026-12-15 ("all as recommended", "path 3 for now", "root 1"), 2026-12-19 ("all toolchains, all secrets", "802 resolve each"), 2026-12-20 ("802 drop checkout npmrc", "802 link limit named"), 2026-12-26 ("830 park it"), all (cs); the convenience-directory rule coordinator; rest builder

State: built (`sandbox-workspace.ts`); `melian doctor` alone opens it

Serves: [promise 17](../promises.md).
