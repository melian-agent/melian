# On macOS, prepare runs on a network that can reach the host

Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), the second of the coordinator's rules and the builder's first choice, for prepare under Apple's `container` tool on macOS

Status: decided for [issue #796](https://github.com/melian-agent/melian/issues/796), not yet built. The ruling is the maintainer's, given on 2026-12-13 in the coordinator's session and relayed by the coordinator on that issue. Every other choice below is the builder's, and says so.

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
- Builder's choice: Melian makes one network for a workspace's prepare with `container network create`, under a name of its own that starts `melian-prepare-`. Each of that prepare's machines joins it, and Melian deletes it once the last of them has ended. So a prepare machine shares a network with no other machine. It never joins the tool's `default` network, where the reviewer's own machines may run, nor another workspace's prepare network. The measurement of 2026-12-12 found that a machine reaches no machine on another network.
- A prepare machine is otherwise the machine every command gets: only the copy mounted, uid 1000, no capabilities, the same limits, a read-only root, and nothing of the host's environment.
- Builder's choice: when a prepare machine's ending cannot be confirmed, Melian leaves its network in place, as it leaves the scratch, since the machine may still be on it.

### Every command after prepare has no network

- Every command `Workspace.run` starts, and the `true` that `melian doctor` runs, starts with `--network none`, on macOS as before.
- Nothing a caller, a recipe, a model or a head supplies can ask for a network for such a command. The port has no option for one, and policy has no key for one.

### Where the prepare commands come from

- The prepare commands, like the image, come from the base's committed root `melian.yaml` alone. They are read from the same base revision the review reads every other policy key from.
- A head's `melian.yaml` sets neither. Nor does a nested `melian.yaml`, `melian.local.yaml`, the user's own configuration, the environment or the command line. The loader already refuses `workspace` in a nested file and in a preference file, and this decision relies on that refusal.
- `melian doctor` reads the recipe from local `main`, or the branch's own `HEAD`, when no remote base resolves, and says so. It runs no prepare command, so it never opens a prepare network.

### What `melian doctor` says

When the committed recipe has prepare commands and a workspace opens, the workspace line warns. It says that prepare's commands run with a network that can reach this Mac and its local network, and still says that a workspace opens. A recipe without prepare commands draws no new warning.

Builder's choice: `melian review` prints no warning of its own here. The reviewer stage that opens a workspace in a review is [issue #780](https://github.com/melian-agent/melian/issues/780), which decides whether a review says so.

### What a kept result's key holds

- The key of a kept prepare result gains the reach of the network prepare ran on, as the adapter names it: `none`, `internet`, or `internet-and-host`. The adapter for macOS names `internet-and-host`.
- Builder's choice: the key takes the reach from the same value each prepare command's request carries to the adapter, never from a second lookup. An adapter refuses a request for a reach it cannot give. So a key cannot name one network while the machine ran on another.
- Example: once a firewall step keeps prepare from the host under the same `container` 1.7.1, a result prepared before it and one prepared after share an image, commands, adapter and tree. Only the reach tells them apart. Without it, a workspace whose prepare is kept from the host would reuse a tree prepared with the host in reach. A prepare with no network at all is told apart the same way.
- Adding the field changes every key, so nothing kept before is reused. A kept result is a cache, so that costs one prepare. [The identity guideline](../guidelines/identity.md)'s row for the kept prepare result changes with the code.

### What stays refused

- A head's change to the image or the prepare commands reaches nothing in its own review, as before.
- The loader refuses `workspace` in a nested `melian.yaml` and in a preference file, as before.
- No policy key, option or head file widens the network, either to a command after prepare or to a network other than prepare's own.
- A head the host does not let run code opens no workspace, so it never reaches a prepare network. That covers a fork's head, and a writer's head under `trust.writers: false`.
- Every other host keeps rule 2 as written. This amendment covers Apple's `container` adapter on macOS alone. On Linux, `ContainerAdapter` still opens nothing. The adapter for Linux, [issue #779](https://github.com/melian-agent/melian/issues/779), must give prepare a network that reaches neither the host nor another machine, or open no workspace with prepare commands.

## What it gives up

The prepare commands are the base's, but they run over the head's tree. `npm ci` runs a package's install scripts, and reads the head's `.npmrc` and the addresses its lockfile names. So during prepare a head's code and configuration can reach the host and its local network, such as a service listening on the Mac or a router's admin page. The maintainer accepted this on 2026-12-13, as his second ruling above records. The workspace opens only for a head the host already lets run code, by the `WriterTrust` a probe takes, so that reach goes to a writer's code or to code the reviewer vouched for. Builder's note: a base can narrow it with commands such as `npm ci --ignore-scripts`.

A kept result prepared with the host in reach can hold whatever the host served, and is reused under its key as any kept result is. A network a crash leaves behind holds no machine, and nothing sweeps it yet, as nothing sweeps a `.staging-` directory.

[design.md](../design.md#a-workspace-runs-commands-in-a-machine-of-its-own) sets out the whole design.
