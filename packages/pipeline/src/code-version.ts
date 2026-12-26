import { createHash } from "node:crypto";
import { moduleHashes, producerModules } from "./code-hashes.ts";
import { Install, maxInstallDirectories } from "./installed-packages.ts";

/**
 * The version of the code that decides `producer`'s result: a SHA-256 over the recorded path and hash of each module its
 * run reaches, read from the recorded table and never from source, which a built package does not ship. The gate's
 * `scripts/code-hashes.test.mjs` fails when the table disagrees with the source. Throws for a producer, or a module, the
 * table does not hold.
 */
export function codeVersion(producer: string): string {
	const modules = Object.hasOwn(producerModules, producer) ? producerModules[producer] : undefined;
	if (modules === undefined) throw new Error(`no code is recorded for the producer ${producer}`);
	const lines = modules.map((path) => {
		const hash = Object.hasOwn(moduleHashes, path) ? moduleHashes[path] : undefined;
		if (hash === undefined) throw new Error(`${producer} reaches ${path}, whose hash is not recorded`);
		return `${path} ${hash}\n`;
	});
	return createHash("sha256").update(lines.join("")).digest("hex");
}

let install: Install | undefined;
let identified: Install | undefined;
let assumed = false;

// Has this process take Melian's install as identified. Problem: a probe's node_modules links to the checkout's, so its
// install is unidentified and reuses nothing, and a test that needs one review to pick up another fails there whatever
// the code does. Only createFakeModels may call it, and only a test may call that: a real review would reuse a stale run.
export function assumeIdentifiedInstall(): void {
	assumed = true;
}

/**
 * Melian's own install, every copy and link beneath the root Node resolves Melian's imports from, so a key holding its
 * digest moves with any package any producer could reach. Read once a process, on first use, since the install does not
 * change under a running review. An install past the bound, as a global one beside other tools can be, reads as
 * unidentified, so a review runs and reuses nothing. Throws for an install Melian cannot read. A process that ran a test's
 * `createFakeModels` gets the same install with `identified` true.
 */
export function melianInstall(): Install {
	install ??= Install.read(import.meta.url, maxInstallDirectories, "unidentified");
	if (!assumed) return install;
	identified ??= Object.create(install, { identified: { value: true } }) as Install;
	return identified;
}
