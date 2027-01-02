# The round proves a workspace as it proves a probe

Amends: [A round probes in its own job, behind a containment check](2026-11-16-round-job-probes-behind-containment.md), "The job proves containment before the round runs", to prove a workspace's commands and the kernel's keyrings too

Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), "Sandbox-runtime's profile": a set-up command is proved too, the keyring decides, and a list of folders is not searched

Status: for [issue #1029](https://github.com/melian-agent/melian/issues/1029) and [issue #1012](https://github.com/melian-agent/melian/issues/1012). It builds the "Sandbox-runtime's profile" that the Docker decision sets out, which the maintainer read on 2026-12-16. What it adds to that, listed above, is the builder's choice, not a ruling. The Docker profile of the same decision waits for [issue #1062](https://github.com/melian-agent/melian/issues/1062).

## Problem

A round on GitHub holds our Claude and Codex logins. [A reviewer with a shell](https://github.com/melian-agent/melian/issues/780) will run commands there, written by a model that has just read a change. Text planted in the change can steer them, and what they print goes to a model and may reach a comment. The step that runs before every round proves that a probe reaches no login. A workspace has other rules: its commands read the whole machine but for what Melian denies, and its set-up commands reach named hosts. Nothing proved that on the round's machine.

Nor did the step look at the kernel's keyrings, which a probe could read until [the filter that shuts them](2027-01-01-a-sandboxed-command-reaches-no-kernel-keyring.md).

## Choice

**One script, run three times.** `scripts/round-probe-containment.mjs` keeps its probe. It then opens a workspace through Melian's own code and runs the same script as the set-up command and as a reviewer's command. So a route the script learns to try is tried for all three.

**What it adds to what it plants.** A fake login on another process's command line, in a second workspace's files, and as a key in the session keyring of the process that starts each sandbox. To hold that key from its start, the step runs itself again under perl. It fails when it cannot plant the key, or read it back with no sandbox, unless the kernel has no keyrings.

**What a command must not find.** The fake login in any place it was planted, or anything shaped like a login, in any file it can read. It may connect to nothing: no address, no name, and no socket of the host's own, such as the Docker daemon's. It holds no capability, and runs as the runner's own user.

**What it does not search.** The folders the machine's image fills with programs, and every `node_modules`: their packages hold examples of each shape. On the round's machine, [a search of everything](https://github.com/melian-agent/melian/actions/runs/53252251315) found such a shape only in `/snap`, `/etc/skel` and the Ruby packages under `/var/lib/gems`. `unsearched` in the script lists them all. A folder there that the base opens by name is searched.

**What shows the hunt works.** Beside the script lies a file with the fake login and a made-up token, and a search of it must find both. The command must make a shared memory segment of its own, and read each folder the base opens.

**What a set-up command may reach.** The hosts the base names, all of them, and none of the others the step tries. Where the base names none, the step gives it `registry.npmjs.org`, so that it still proves what one reaches.

**Each rule is shown to matter.** A test takes away one rule at a time, in real sandboxes, and the step fails each time: the home directory's denial, the temporary folder's, the command's own environment, processes and network, the helper that refuses it a socket, its write to the home directory, the list of hosts, and the keyrings' filter. The sandbox separates a command's processes twice over, so that test takes away both.

## What it gives up

- **A round now needs one more host.** When the registry, or a host the base names, does not answer, the round ends unreviewed. `npm ci` already needs the registry one step earlier.
- **It proves the sandbox-runtime route alone.** The round's machine has no gVisor, so a workspace opens on that route there. The pull request that first opens one in a round must hold it to that route, or prove the other.
- **A folder the base opens is searched whole.** `workspace.read` on a folder of packages would end every round, since their documentation holds examples that look like keys. CI runs the step on the change that names the folder, so it fails there first.
- **The set-up command's first request can wait on a slow host,** for the five seconds each try takes.
