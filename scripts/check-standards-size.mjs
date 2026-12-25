import { posix } from "node:path";
import { visibleText } from "../packages/core/src/render.ts";
import { loadStandards, StandardsInventory, standardsLimits } from "../packages/core/src/standards.ts";

// Melian stops reading a standards file past standardsLimits.fileBytes, and a chain past totalBytes, and the round then
// reads "not reviewed". The gate fails earlier, at this share, so a lane splits a file before a round finds it.
export const share = 7 / 8;
export const fileBound = Math.floor(standardsLimits.fileBytes * share);
export const chainBound = Math.floor(standardsLimits.totalBytes * share);

// Each chain is the standards one directory's files get, as loadStandards collects them: its own and its ancestors'
// carriers and everything they import.
export function sizeProblems(chains) {
	const problems = new Map();
	for (const { directory, sections } of chains) {
		for (const { path, bytes } of sections)
			if (bytes > fileBound)
				problems.set(
					path,
					`${visibleText(path)} is ${bytes} bytes; the gate allows ${fileBound}, ${share * 8}/8 of the ${standardsLimits.fileBytes} past which Melian stops reading a standards file. Split it along its sections.`,
				);
		const total = sections.reduce((sum, { bytes }) => sum + bytes, 0);
		if (total > chainBound)
			problems.set(
				`chain:${directory}`,
				`the standards for ${visibleText(directory)} total ${total} bytes; the gate allows ${chainBound}, ${share * 8}/8 of the ${standardsLimits.totalBytes} past which Melian stops reading them.`,
			);
	}
	return [...problems.values()];
}

export async function readChains(root) {
	const inventory = await StandardsInventory.inspect(root, { kind: "worktree" });
	const directories = [...new Set(inventory.entries.map(({ path }) => posix.dirname(path)))].sort();
	const chains = [];
	for (const directory of directories) {
		const loaded = (await loadStandards(root, { kind: "worktree" }, directory)).map(({ path, content }) => ({
			path,
			bytes: Buffer.byteLength(content, "utf8"),
		}));
		// The loader omits a carrier that holds only imports, yet still reads it whole, so count it from the inventory.
		const returned = new Set(loaded.map(({ path }) => path));
		const importOnly = inventory.entries
			.filter((entry) => "bytes" in entry && !returned.has(entry.path) && governs(entry.path, directory))
			.map(({ path, bytes }) => ({ path, bytes }));
		chains.push({ directory, sections: [...loaded, ...importOnly] });
	}
	return chains;
}

function governs(carrier, directory) {
	const folder = posix.dirname(carrier);
	const owner = folder === ".melian/standards" ? "." : folder.replace(/\/\.melian\/standards$/, "");
	return owner === "." || directory === owner || directory.startsWith(`${owner}/`);
}
