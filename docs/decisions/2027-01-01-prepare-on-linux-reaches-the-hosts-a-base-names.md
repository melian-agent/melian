# Prepare on Linux reaches the hosts a base names

Amends: [A Linux workspace runs commands under sandbox-runtime](2026-12-13-a-linux-workspace-runs-commands-under-sandbox-runtime.md), that no workspace with prepare commands opens on Linux, and that a command reads another workspace's copy and scratch
Amends: [A workspace runs commands in a machine of its own](2026-12-12-a-workspace-runs-commands-in-a-machine-of-its-own.md), that a prepare result is kept, under sandbox-runtime alone
Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), which issue gives prepare its network under Docker
Amends: [The Docker adapter as built](2026-12-20-the-docker-adapter-as-built.md), which issue lets prepare run under Docker

Status: the maintainer ruled on 2026-12-13, in the coordinator's session, on what prepare may reach on Linux: "named hosts or defined policy that allows more, repos choice". [Issue #800](https://github.com/melian-agent/melian/issues/800) builds the named hosts. The means are a builder agent's, which the coordinator agreed to on 2027-01-01. It closes [issue #813](https://github.com/melian-agent/melian/issues/813) too, by the maintainer's ruling of 2026-12-15 that a follow-up keeps workspaces apart.

## Problem

A workspace's prepare commands install a project's dependencies, so they need a network. They run the change's own install scripts, so that network is also the change's. Linux had no answer to what it may reach, and opened no workspace for a recipe with prepare commands. So no reviewer there could run a test that needs a package.

Example: a base's `melian.yaml` says `prepare: [npm ci]`. A writer's change adds a `postinstall` script. `npm ci` must reach the registry, and the script must not reach anywhere else.

## Choice

The base names the hosts in `workspace.hosts`. Each prepare command reaches those and nothing else. Every later command reaches nothing. Without the key, a recipe with prepare commands opens no workspace on Linux, as before.

- **A host is one exact name, in one spelling:** lower-case, two labels or more, no full stop at the end, and no port. A wildcard is refused, since whoever holds one name under it is let in. So are an address, `localhost` and the names under it, which are this machine.
- **The hosts are each command's own.** `RuntimeSandbox.pass` registers them with sandbox-runtime under 16 random bytes, which the command's proxy address carries. They end before Melian kills the command, and a command that never started ends them too. The command can read its ID and keep it, and a later command finds it worth nothing. Closing prepare ends any command of it that still runs.
- **Two workspaces open at once stay apart.** sandbox-runtime's proxy answers to an ID, whoever presents it. A command could read another workspace's files, and so an ID that an install script wrote there, and reach that one's hosts. Now each command has the host's temporary folder hidden from it, by its real path too, and is shown its own two folders there. And only a prepare command is shown the proxy's socket, so to any other an ID is worth nothing. Between two that prepare at once, the hidden ID alone stands. A test looks for it in files and in the processes. No workspace opens where the base would open the temporary folder whole, or where that folder is `/`.
- **A host that never answers holds up nothing.** When the last sandbox closes, sandbox-runtime waits for the far end of each connection through its proxy. A stalled registry would have held the workspace for good, and every later probe in the same process. An install script could do it on purpose. So Melian ends those connections first. sandbox-runtime gives no way to reach them, so `probe.ts` learns of its servers from Node's `net.server.listen` tracing channel, which Node calls experimental. A real-sandbox test stalls a host, and fails if a release of either changes that.
- **No prepare result is kept on this route,** so each open prepares again. A kept result is only as good as its key. Prepare here runs the host's own programs, may read the folders the base opens, and behind a proxy reaches what that proxy decides. Three rounds of review each found another way for one of these to change and the key not to. Nothing keeps a result yet, so nothing is lost today. [Issue #780](https://github.com/melian-agent/melian/issues/780) may ask for it back, once it can say what an install costs.

Two ways to write it look simpler, and both are wrong. sandbox-runtime takes a list of hosts with each command, and ignores it: with a host there, the proxy still refused it. And the list it takes when it starts is the whole process's, so a host there opens to every probe that runs beside prepare. A test holds each.

## What an attacking review found

It ran before the code, on [the issue](https://github.com/melian-agent/melian/issues/800#issuecomment-8271255724), against sandbox-runtime 0.0.81. With one host named, these were refused: another host, a redirect to another, this machine and a cloud's metadata address by number, DNS for another name, a command beside prepare, and a registry that the change's `.npmrc` names.

## What it gives up

- **A named host hears whatever the change's install scripts say to it,** in the names they ask it for. They can read the change and the machine's system files, and no login. So a base names few hosts, and none where a stranger can store things.
- **A named host may lead into a private network.** The team names it in its own base, and a company's registry is the ordinary case. sandbox-runtime refuses a name that leads to this machine or to a cloud's metadata address.
- **Behind a proxy of the machine's own it refuses neither,** since that proxy finds the name. `melian doctor` says so where the machine names one. Refusing prepare there would leave a company's network, and a cloud session, with no installed dependencies.
- **A connection already open outlives the hosts.** sandbox-runtime asks for the ID only as a connection opens, and has no way to end one command's. Every connection ends with its command. So this takes a command that survives three kills, and its connection leads to a host the base named.
- **A second Melian with another temporary folder is not hidden.** A command can read its files where `TMPDIR` differs between the two, since neither knows of the other. It can't use its hosts. It may find the other's ID and the proxy's socket, but sandbox-runtime lets no command open a local socket. I ran that on 2027-01-01 with two Melians: the same request reached the host from outside a sandbox, and failed with `EPERM` from a command.
- **A program kept in the host's temporary folder is out of a command's reach,** unless the base opens its folder. What a command writes into the hidden folder beside its own goes to memory, and is gone when it ends, as in the denied home directory.
- **A proxy that signs with its own certificate** needs `NODE_USE_SYSTEM_CA=1` in front of `npm ci`, in the base's own command.
- **A wider reach, up to the whole internet,** which the ruling allows, is [issue #1014](https://github.com/melian-agent/melian/issues/1014). sandbox-runtime refuses to hold it for one command.
- **Docker still refuses prepare,** until [issue #1015](https://github.com/melian-agent/melian/issues/1015). A trusted head falls back to sandbox-runtime, and an untrusted head gets no installed dependencies.
- **On a Mac the key changes nothing.** Prepare there reaches the internet and the host, by [the ruling of 2026-12-13](2026-12-13-prepare-on-macos-reaches-the-host.md).
