# On macOS, prepare runs on a network that can reach the host

Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), the second of the coordinator's rules and the builder's first choice, for prepare under Apple's `container` tool on macOS

Status: built for [issue #796](https://github.com/melian-agent/melian/issues/796). The rulings are the maintainer's, given on 2026-12-13 in the coordinator's session and relayed by the coordinator on that issue. Every other choice below is the builder's, and says so. Several answer [the attacking review of this decision](https://github.com/melian-agent/melian/issues/796#issuecomment-7666980289), as the coordinator asked; that ask is an answer on approach, not a ruling.

## Problem

A workspace's prepare step installs dependencies, so it needs the internet. Rule 2 of the workspace decision asks for a network that reaches the internet and neither the host nor another machine. Apple's `container` 1.7.1 gives no such network. Measured on 2026-12-12, a network made with `container network create` reached a listener on the host, through its gateway and through the host's LAN address.

So since [pull request #782](https://github.com/melian-agent/melian/pull/782), a recipe with prepare commands opens no workspace on macOS. A repository whose recipe runs `npm ci` gets no shell reviewer on a Mac, and most repositories need such a recipe.

## The maintainer's ruling

On 2026-12-13, in the coordinator's session, the maintainer ruled that on macOS a workspace's prepare step may run with a network that can reach the host. A firewall step that keeps prepare from the host is a later enhancement, [issue #797](https://github.com/melian-agent/melian/issues/797).

The coordinator recorded the reason on [issue #796](https://github.com/melian-agent/melian/issues/796): the prepare commands come from the base branch's configuration, never from the pull request under review, so a writer chose them. Commands run after prepare still get no network.

He ruled again on 2026-12-13, in the coordinator's session, as [recorded on the issue](https://github.com/melian-agent/melian/issues/796#issuecomment-7666793673). He was told that a prepare command such as `npm ci` runs the install scripts of the code under review, and answered "accept as is". So during prepare on macOS, a trusted head's install scripts can reach the host and the local network. A workspace still opens only for a head the host already lets run code, and `melian doctor` warns of the reach.

## Decision

### Which machine gets a network, and when

- Only a prepare command's machine gets a network, and only while that command runs. Under `container` on macOS that network reaches the internet, the host and the host's local network.
- A prepare machine starts only after the head's trust is checked, the recipe is validated, and no kept result matches its key. A kept result that matches skips prepare, so it opens no network.
- Builder's choice: Melian makes one network for a workspace's prepare with `container network create`, under a name of its own that starts `melian-prepare-`. Each of that prepare's machines joins it. So a prepare machine shares a network with no other machine. It never joins the tool's `default` network, where the reviewer's own machines may run, nor another workspace's prepare network. The measurement of 2026-12-12 found that a machine reaches no machine on another network, and the attacking review measured the same.
- A prepare machine is otherwise the machine every command gets: only the copy mounted, uid 1000, no capabilities, the same limits, a read-only root, and nothing of the host's environment.

### The port, and the network's life

Builder's choice, on the attacking review's third point. The port gains two members:

- `WorkspaceAdapter.reach`, the reach of the network the adapter gives prepare: `none`, `internet` or `internet-and-host`. The workspace reads it once, before it computes the key, and puts that one value in the key and in every prepare request.
- `WorkspaceAdapter.prepare()`, which creates the prepare network and returns a `PrepareScope`. The scope starts each prepare command on its network, and its `close()` deletes the network. The scope owns the network's life; the workspace owns the scope.

Its order and its bounds:

- The workspace opens a scope only after the kept-result lookup misses, inside the prepare path, and closes it in a `finally`. A failed prepare command, a bound and a thrown error all reach that `finally`.
- `adapter.unavailable()` creates nothing and runs nothing. It runs before the kept-result lookup, and `melian doctor` calls it with a recipe that may come from the branch's own `HEAD`, so anything it made would come before the lookup and outside a review.
- `reach` is a required field of `AdapterRequest`, never optional. `adapter.start` serves only reach `none`. A scope serves only the adapter's own reach. Each refuses any other with `WorkspaceError` `unavailable`. So a key cannot name one network while the machine ran on another.
- Creation fails when the name already exists: Melian treats any non-zero exit of `container network create` as a failure, and never adopts a network it did not make. The tool's own refusal of an existing name backs this. The network carries a `--label` naming its owner, Melian's pid and that process's start time.
- When a prepare machine's ending cannot be confirmed, the scope's `close()` deletes nothing, as the workspace leaves its scratch, since the machine may still be on the network. The tool also refuses to delete a network a machine is on.
- When the delete fails after a prepare that succeeded, the open fails with `WorkspaceError` `unavailable`, naming the network and the command that deletes it. The prepared result is still kept where a keep directory is set, since every machine's ending was confirmed, so the next open reuses it and opens no network. This needs no new channel for a warning, and leaves nothing behind unreported.

### A crash mid-prepare

The attacking review found that a crash during prepare leaves a running machine. It killed a `container run --rm` client by its recorded pid, and the machine kept running and still reached a listener on the host. The tool refuses to delete a network while a machine is on it. Melian bounds a command's time from the host, so once Melian is dead, a prepare whose install script never exits keeps the host in reach with no time limit. Nothing sweeps the machine or its network, and each leftover network holds a /24 of the tool's pool.

The attacking reviewer then measured that a deadline inside the machine holds only where the image's `timeout` is GNU's and runs as pid 1, and that a host process deleting the machines at the deadline held in every image.

The maintainer ruled on 2026-12-13, in the coordinator's session, as [the coordinator recorded](https://github.com/melian-agent/melian/issues/796#issuecomment-7668818201): if Melian dies mid-prepare, a prepare machine may keep running with the host in reach until someone removes it. He accepts that until [issue #788](https://github.com/melian-agent/melian/issues/788) ships. No watchdog is built.

Builder's choice: `melian doctor` shows what a prepare left, so it can be seen and removed. Its `prepare leftovers` line lists each `melian-prepare-` network the tool still holds, with the machines on it, as a warning that names the commands that remove them. It creates and deletes nothing. When the tool cannot list its networks or machines, the line says it could not look, never that there are none. A network still in use by a prepare that is running shows there too, so the line says so. The owner label above serves a sweep, should issue #788 want one.

### Every command after prepare has no network

- `Workspace.run`, after a reset included, and `Workspace.availability`, the `true` that `melian doctor` runs, always send reach `none`. Builder's choice: a test fails if either can send anything else, whatever a caller passes in a run's limits.
- `adapter.start` gives a request with reach `none` `--network none`, on macOS as before. Policy has no key for a network, and the schema refuses one as unknown.

### Where the prepare commands come from

- The prepare commands, like the image, come from the base's committed root `melian.yaml` alone. They are read from the same base revision the review reads every other policy key from.
- A head's `melian.yaml` sets neither. Nor does a nested `melian.yaml`, `melian.local.yaml`, the user's own configuration, the environment or the command line. The loader already refuses `workspace` in a nested file and in a preference file, and this decision relies on that refusal.
- `melian doctor` reads the recipe from local `main`, or the branch's own `HEAD`, when no remote base resolves, and says so. It runs no prepare command and creates no network.
- Builder's choice, a requirement on [issue #780](https://github.com/melian-agent/melian/issues/780) and not work here: the reviewer stage loads the recipe from the base revision. Its tests include one where the head's `melian.yaml` changes `workspace.prepare`, and the head's commands never reach the adapter. `loadConfig` returns whichever commit's policy its caller names, so this rests on the caller.

### What `melian doctor` says

When the committed recipe has prepare commands and a workspace opens, the workspace line warns. It says that prepare's commands run with a network that can reach this Mac and its local network, and still says that a workspace opens. A recipe without prepare commands draws no new warning.

Builder's choice: `melian review` prints no warning of its own here. The reviewer stage that opens a workspace in a review is [issue #780](https://github.com/melian-agent/melian/issues/780), which decides whether a review says so.

### What a kept result's key holds

- The key of a kept prepare result gains `reach`, read from `WorkspaceAdapter.reach` as above. The adapter for macOS names `internet-and-host`.
- Example: once a firewall step keeps prepare from the host under the same `container` 1.7.1, a result prepared before it and one prepared after share an image, commands, adapter and tree. Only the reach tells them apart. Without it, a workspace whose prepare is kept from the host would reuse a tree prepared with the host in reach. A prepare with no network at all is told apart the same way.
- Builder's choice, on the attacking review's second point: the key covers the adapter's own code. The key's `adapter` field is the tool's version, such as `container 1.7.1`, and `codeVersion("workspace")` reaches only what `workspace.ts` imports. The adapter is injected, so a change to how `container-workspace.ts` shapes a prepare machine left every key unchanged. So `scripts/code-hashes.mjs` lists `container-workspace.ts` beside `workspace.ts` for the `workspace` producer, as it lists `npm-source.ts` for `lens`, with a test that the producer reaches it. That is one entry in an existing list, on a mechanism already proved. Carrying a code version in `kind` instead would need the adapter to compute one, and would make `kind` name two things.
- The key leaves out the prepare network's name, subnet, gateway and DNS server, which is the gateway. Melian draws the name at random for each prepare, and the tool assigns the rest from its pool for each network. So all four differ between two prepares of the same inputs, and keying any of them would reuse nothing. A prepare command can read them and write them into its tree, as it can read the clock; that is the existing gap that a kept result is reused whenever its key matches.
- Adding the field changes every key, so nothing kept before is reused. A kept result is a cache, so that costs one prepare. [The identity guideline](../guidelines/identity.md)'s row for the kept prepare result names the field, the adapter's code and the four exclusions with their reasons.

### What stays refused

- A head's change to the image or the prepare commands reaches nothing in its own review, as before.
- The loader refuses `workspace` in a nested `melian.yaml` and in a preference file, as before.
- No policy key, option or head file widens the network, either to a command after prepare or to a network other than prepare's own.
- A head the host does not let run code opens no workspace, so it never reaches a prepare network. That covers a fork's head, and a writer's head under `trust.writers: false`.
- Every other host keeps rule 2 as written. This amendment covers Apple's `container` adapter on macOS alone. On Linux, `ContainerAdapter` still opens nothing. The adapter for Linux, [issue #779](https://github.com/melian-agent/melian/issues/779), must give prepare a network that reaches neither the host nor another machine, or open no workspace with prepare commands.

## What it gives up

The prepare commands are the base's, but they run over the head's tree. `npm ci` runs a package's install scripts, and reads the head's `.npmrc` and the addresses its lockfile names. So during prepare a head's code and configuration can reach the host and its local network, such as a service listening on the Mac or a router's admin page. The maintainer accepted this on 2026-12-13, as his second ruling above records. The workspace opens only for a head the host already lets run code, by the `WriterTrust` a probe takes, so that reach goes to a writer's code or to code the reviewer vouched for. Builder's note: a base can narrow it with commands such as `npm ci --ignore-scripts`.

A kept result prepared with the host in reach can hold whatever the host served, and is reused under its key as any kept result is.

A new network can come up with no route at all. The attacking review made seven on one Mac, and the first two reached nothing: no internet, no DNS and no host, with `network inspect` showing the same shape as a working network's. The cause is unknown. A prepare there fails closed, as `refused`, so it costs reliability and not safety. But the failure then reads as the recipe's, and `melian doctor`, which creates no network, cannot warn of it. The builder measured on 2026-12-13 that a fresh network can also take a second to route: of two made at once, one failed its first fetch and passed its second. So a base's prepare command that fetches may need to retry, as the real-container tests' prepare does.

Whether a prepare machine reaches the reviewer's own machines through ports they publish on the host is unknown. The attacking review's probe of it was inconclusive.

[design.md](../design.md#a-workspace-runs-commands-in-a-machine-of-its-own) sets out the whole design.
