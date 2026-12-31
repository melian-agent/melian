# Can Enola catch a reader importing the code that publishes a review?

The [guidance for shared rules](../../AGENTS.md#briefs) asks for a forbidden import and a permitted one. This example tests direct imports. [Issue #979](https://github.com/melian-agent/melian/issues/979) covers adoption and the verdict Melian gives. The rules below have no effect on this repository.

## Repeat the experiment

Use a disposable copy of the package sources, package manifests and `enola/` from [the tested revision](https://github.com/melian-agent/melian/tree/73b3d994d85fddcab809cc4f92b39ff6d60e7610). Use Enola 0.4.40 from [the tool manifest](../../tools.yaml). In that copy, save this as `enola/constraints/readers.yaml`.

```yaml
components:
  - name: review-readers
    kind: dependency
    match:
      - packages/pipeline/src/recorded-round.ts
      - packages/pipeline/src/settled-round.ts
      - packages/pipeline/src/coverage-reader.ts
  - name: review-writers
    match:
      - packages/pipeline/src/publish.ts
      - packages/pipeline/src/review.ts
      - packages/cli/src/**
      - packages/github/src/**
rules:
  - id: readers-no-execution
    forbid: review-readers
    to: review-writers
    via: imports
    because: "Reading stored evidence must work without running a review or publishing a result."
  - id: readers-no-host
    forbid: review-readers
    to_name: ["@melian-agent/cli", "@melian-agent/cli/*", "@melian-agent/github", "@melian-agent/github/*"]
    via: imports
    because: "Hosts supply evidence and publish the result. Keep host dependencies out of the readers."
```

Run these commands from the disposable copy. Use a fresh directory for the baseline.

```sh
baseline=$(mktemp -d)
enola --generate .
enola constraints lint .
cp -R .enola/. "$baseline/"
enola check --baseline="$baseline" --format=sarif --fail-on=constraints .
```

Run the last command again after each change below. Insert a single side-effect import such as `import "./publish.ts";` at line one. Restore the source before trying the next row. The files are under `packages/pipeline/src/`.

| File | Import | Observed rule |
| --- | --- | --- |
| recorded-round.ts | ./publish.ts | readers-no-execution |
| settled-round.ts | ./review.ts | readers-no-execution |
| coverage-reader.ts | @melian-agent/github | readers-no-host |
| recorded-round.ts | @melian-agent/cli | readers-no-host |
| settled-round.ts | @melian-agent/github/testing | readers-no-host |
| coverage-reader.ts | @melian-agent/cli/main | readers-no-host |
| settled-round.ts | ../../github/src/provider.ts | readers-no-execution |
| coverage-reader.ts | ../../cli/src/main.ts | readers-no-execution |
| recorded-round.ts | ./task-timing.ts | none |
| review.ts | ./publish.ts | none |

Each forbidden import returned exit 1 and identified the edited file at line one. The unchanged tree and both controls returned exit 0. The subpaths test name matching only. Enola does not establish that the package exports them.

Finally, leave out the candidate policy and generate a fresh baseline without it. The first import now returns exit 0. This keeps the policy identical on both sides of each comparison.
