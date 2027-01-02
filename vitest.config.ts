import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";
import { needTags } from "./test-needs.ts";

export default defineConfig({
	ssr: {
		resolve: {
			conditions: ["@melian-agent/source", ...defaultServerConditions],
		},
	},
	test: {
		include: ["packages/*/test/**/*.test.ts", "scripts/**/*.test.mjs"],
		globalSetup: ["./test-needs.ts"],
		runner: "./test-needs-runner.ts",
		tags: [
			...(await needTags(import.meta.dirname, process.env)),
			{
				name: "macos",
				description:
					"Also runs on macOS: its outcome depends on how the platform's clock, shell or signals end a real process.",
			},
		],
	},
});
