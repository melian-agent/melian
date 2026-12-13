# A verdict main stored with the unverified cap

`verdict.json` is the verdict `main` at dcf0c3573 stored for one P1 lens report that no verifier judged, capped at advisory. A temporary test in a worktree of that commit wrote it:

```ts
new Adjudication({
	findings: [Finding.create({ ...evalInput, resolution: undefined, source: { check: "lens.a", version: "v1@careful" }, failureScenario: "An empty input fails." })],
	manifest: [],
	checks: [],
	config: defaultConfig,
	verificationRan: true,
}).adjudicate().toJSON();
```

`packages/core/test/render.test.ts` renders it beside a verdict the current code decides, so the cap's reason reads true of both. Never edit it by hand.
