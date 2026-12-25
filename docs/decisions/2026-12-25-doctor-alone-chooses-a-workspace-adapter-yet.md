# Doctor alone chooses a workspace adapter, until a review opens one

Amends: [A Linux workspace runs commands in Docker on gVisor](2026-12-16-a-linux-workspace-runs-commands-in-docker-on-gvisor.md), which pull request adds the review's `--workspace` and `--workspace-cause` options and the fallback's record
Amends: [The Docker adapter as built](2026-12-20-the-docker-adapter-as-built.md), what chooses the adapter

Status: active. The coordinator chose this on 2026-12-25, [recorded on issue #879](https://github.com/melian-agent/melian/issues/879#issuecomment-8051400380), as a choice of approach and not a ruling. The rule for which adapter opens, and for which head, is the maintainer's and stays as the Docker decision states it.

## The problem

The Docker decision gives the adapter's pull requests three things that belong to a review: `--workspace` on `melian review`, `--workspace-cause`, and a stored record that says a run fell back. No review opens a workspace until [issue #780](https://github.com/melian-agent/melian/issues/780), the reviewer with a shell. For example, `melian review --workspace docker` would be accepted today and change nothing, so a reader would think a review ran in Docker. The record would be a stored shape that nothing writes.

## The choice

[Issue #879](https://github.com/melian-agent/melian/issues/879) builds the choice itself and `melian doctor`'s part of it. Issue #780 builds the review's two options and the record, with the tests the Docker decision asks for, the refusal of an unknown cause among them. `melian review --workspace` is refused until then.

## The rule in code

`LinuxAdapters` in `packages/pipeline/src/workspace-choice.ts` holds the rule. `ask` puts the recipe to the host once: it finds Docker, and `DockerAdapter.refusal` runs every check an open runs, the kernel check included. `choose` then answers for one head from its `WriterTrust` and the base's `trust.writers`, by the same `headRefusal` that `Workspace.open` applies.

| | Docker opens | Docker refuses |
|---|---|---|
| Nothing named, trusted head | Docker | sandbox-runtime, with Docker's refusal as the fallback's cause |
| Nothing named, untrusted head | Docker | none |
| `docker` named, any head | Docker | none |
| `sandbox` named, trusted head | sandbox-runtime, Docker never asked, no fallback | the same |
| `sandbox` named, untrusted head | none | none |

- **A host that cannot answer is not a refusal.** When a step fails before Docker says anything, such as a full disk where Melian makes the client's directory, `ask` rejects and nothing opens for any head. Only a `DockerRefusal` lets a trusted head fall back.
- **An open repeats Docker's checks.** `Workspace.open` asks the adapter again, so an adapter that passed the choice and fails at the open opens nothing. That costs one more kernel check, and no open rests on an earlier answer, as the Docker decision asks.
- **The choice does not ask sandbox-runtime whether it can open.** Its adapter serves one workspace and says why at the open.

## What doctor says

The `workspace` line names the adapter for each kind of head. It gives Docker's cause and, on this terminal alone, the detail. For a missing `runsc` it says how to add it. Where sandbox-runtime would open, the line is a warning that commands run the machine's programs and not `workspace.image`, which [issue #816](https://github.com/melian-agent/melian/issues/816) asked for. Where Docker opens there is no such warning, since Docker runs the image.

An untrusted head's answer is what the adapter rule gives. `Workspace` still refuses every untrusted head before it asks an adapter, as the Docker decision says.

On macOS `--workspace` takes only `container`, as the Docker decision says. Any other platform has no adapter, and the option takes only `container` there too.
