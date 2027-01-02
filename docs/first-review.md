# Run your first review

Use Node 24.15 or a later 24.x release and npm 11.10 or later. Install Melian from a separate checkout you trust. The linked command runs that checkout’s current source.

```sh
git clone https://github.com/melian-agent/melian.git
cd melian
npm ci --ignore-scripts
cd packages/cli
npm link
```

In the repository you want to review, check out your branch. Commit the change you want reviewed. Run `melian doctor` from the repository root.

## Choose a model

Melian can use a provider you signed into with Pi. For example, use `/login` in Pi to sign in to OpenAI Codex. Run `melian doctor` again and check that it sees your provider.

If you have no model routes, doctor prints a `models` block. Copy it into `melian.yaml` to use that example, or substitute a model your account can use. The example uses one model for every job. For an independent check, route `verifier` to a different model. Keep credentials out of the file.

## Check what runs

TypeScript checks use the TypeScript your repository has installed, which must be 4.1 or later, or Melian's own where it has none. With an older one, the review reads **not reviewed**. By default, they use the root `tsconfig.json`. If you only have package projects, choose the project you want checked.

```yaml
static:
  tsc:
    project: packages/app/tsconfig.json
```

Melian checks the selected project. It follows references only when TypeScript lists no files for that project. If your team accepts a skipped TypeScript check, use the following setting instead. Merge it with any existing list.

```yaml
checks:
  allowSkip: [static.tsc]
```

Without that permission, a missing project leaves the review **not reviewed**. Biome can still check JavaScript. A mutation check needs production TypeScript to give evidence.

## Let the sandbox start on Ubuntu

On Linux, Melian runs a reviewer's probes and commands in a sandbox that needs `bubblewrap`, `socat` and `ripgrep`. Ubuntu can stop it with two defences: a kernel setting, on by default since 24.04, and a security profile for bubblewrap, which 26.04 adds. The sandbox then starts nothing, and nothing runs outside it. `melian doctor` names each defence it finds and the command that lifts it.

Melian never runs these commands. Each weakens a defence for every program on the machine until it restarts. That suits a machine made for one job, such as GitHub's runners. On a laptop, it is your choice.

In a GitHub workflow, add this step before Melian runs:

```yaml
- name: Let Melian's sandbox start
  run: |
    sudo apt-get update
    sudo apt-get install -y bubblewrap socat ripgrep
    if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
      sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
    fi
    if sudo grep -qs '^bwrap ' /sys/kernel/security/apparmor/profiles; then
      sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict
    fi
```

## Read the result

Run `melian doctor` to check the settings. Replace `main` below with your base branch. A review can spend your model allowance.

```sh
melian review main
melian findings main
```

The second command lists the saved findings, including old notes the review counted in unchanged files. Use `melian findings main --json` for the full record. Neither command posts to GitHub.
