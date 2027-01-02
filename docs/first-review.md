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

By default, TypeScript checks use the root `tsconfig.json`. If you only have package projects, choose the project you want checked.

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

## Read the result

Run `melian doctor` to check the settings. Replace `main` below with your base branch. A review can spend your model allowance.

```sh
melian review main
melian findings main
```

The second command lists the saved findings, including old notes the review counted in unchanged files. Use `melian findings main --json` for the full record. Neither command posts to GitHub.
