#!/usr/bin/env node
import "./warnings.ts";
import { cleanupSessionResources } from "@melian-agent/pipeline";
import { main } from "./main.ts";

try {
	process.exitCode = await main(process.argv.slice(2), {
		cwd: process.cwd(),
		env: process.env,
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
		color: process.stdout.isTTY === true && (process.env.NO_COLOR ?? "") === "",
		tty: process.stdout.isTTY === true,
		...(process.argv[1] === undefined ? {} : { executable: process.argv[1] }),
		startedAt: Math.floor(performance.timeOrigin),
	});
} finally {
	try {
		cleanupSessionResources();
	} catch {
		// A provider failure must not replace the command's result or expose a credential.
		process.stderr.write("melian: could not close every model session.\n");
	}
}
