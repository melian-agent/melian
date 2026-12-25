# Issue 880, first fix pass: the sweep takes only a dead run's, and all of it

For [issue #880](https://github.com/melian-agent/melian/issues/880) on [pull request #933](https://github.com/melian-agent/melian/pull/933), after its first three reviews at `bbc13440d`. [The report](https://github.com/melian-agent/melian/pull/933#issuecomment-8078446314) lists every finding with its answer, and [the decision](../decisions/2026-12-25-the-next-workspace-clears-what-a-dead-run-left.md) holds the rules as they now stand.

- **A container's label is read as JSON.** Printed as it stood, a label with a line break read as another container, and the sweep removed that one.
- **A process names itself once.** One failed `ps` had left a container with no owner beside a folder that named one, so the folder went while the container ran.
- **Each entry's owner is checked by itself,** a half-finished removal included.
- **Every folder an open makes is swept,** Docker's kernel check, a client's settings, npm's and a prepare result's half-made copy included. A zombie counts as gone.
- **Folder names are shorter,** so a command keeps room for a socket's path under `TMPDIR`.
- **A copy is held to the workspace's size,** and counts each link of a file. An empty head counts its root alone.
- **git's output is held to 1 MiB again.** A limit passed as `undefined` had taken Node's own default off.

Left as a limit: a copy that would share its storage is charged its whole size.

## Runs

The test of each fault failed on the old code first, for the reported reason. `docker-workspace-real.test.ts` passes 13 of 13 on Docker 29.9.3 with gVisor, and its test of hostile labels failed with the old listing, which removed two containers the sweep had no claim to. `sandbox-workspace-real.test.ts` passes 28 of 28 as an unprivileged user.

Three came after their fix, so each was run again with the old code put back. The zombie's folder stayed, `expected [ Array(1) ] to deeply equal []`. So did a dead run's half-made copy beside the kept result. Each small folder kept a random name, `expected 'melian-docker-cSaajW' to match …`.

## Mutants

[The inventory](2026-12-25-issue-880-fix-pass-one-mutants.json) covers `bbc13440d...e35bce6d8`: 84 mutants, 82 killed and 2 equivalent, each kill run alone against its named test, which passes unmutated. One was run by hand in brackets, since `&&` beside `??` does not parse as generated. A first run found two that survived, a zombie's longer state and `.trash` inside a name, and each now has a test.

`sandbox-workspace.ts` sends signals, and a folder's prefix is a name the enumerator does not change, so five more were run by hand: each folder under another prefix, and npm's outside its scratch. Three survived, and the names of npm's and Docker's two folders now have tests.
