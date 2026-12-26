import { createHash } from "node:crypto";
import { GraphSnapshot } from "@melian-agent/core";
import { expect, it } from "vitest";

const parts = { tree: "a".repeat(40), version: "0.4.27", binary: "b".repeat(64), config: "c".repeat(64) };

it("rejects invalid graph key syntax and unknown key fields", () => {
	for (const invalid of [
		{ ...parts, tree: "HEAD" },
		{ ...parts, version: "latest" },
		{ ...parts, binary: "binary" },
		{ ...parts, config: "config" },
		{ ...parts, extra: true },
	])
		expect(() => GraphSnapshot.key(invalid)).toThrow("Invalid graph key parts");
});

it("validates stored snapshot syntax before comparing graph identities", () => {
	const files = {
		"facts.jsonl": "",
		"insights.json": "[]",
		"receipt.json": JSON.stringify({
			format_version: 1,
			enola_version: parts.version,
			snapshot_id: `sha256:${"d".repeat(64)}`,
		}),
	};
	const snapshot = GraphSnapshot.create(parts, files);
	expect(GraphSnapshot.parse(JSON.stringify(snapshot.toJSON()), files, parts).files()).toEqual(files);
	const others = [
		{ tree: "0".repeat(40) },
		{ version: "9.9.9" },
		{ binary: "0".repeat(64) },
		{ config: "0".repeat(64) },
	];
	const keys = [parts, ...others.map((other) => ({ ...parts, ...other }))].map((each) => GraphSnapshot.key(each));
	expect(new Set(keys).size).toBe(5);
	// A graph made while a checkout still read .gitattributes sits under the key of the parts alone.
	const { tree, version, binary, config } = parts;
	const before = createHash("sha256").update([tree, version, binary, config].join("\0")).digest("hex");
	expect(snapshot.key).not.toBe(before);
	expect(() => GraphSnapshot.parse(JSON.stringify({ ...snapshot.toJSON(), key: before }), files, parts)).toThrow();
	expect(() =>
		GraphSnapshot.parse(JSON.stringify({ ...snapshot.toJSON(), snapshotId: "invalid" }), files, parts),
	).toThrow("Invalid graph entry");
});

it("refuses an entry whose artifact hashes disagree with its files, though the rest agrees", () => {
	const files = {
		"facts.jsonl": "",
		"insights.json": "[]",
		"receipt.json": JSON.stringify({
			format_version: 1,
			enola_version: parts.version,
			snapshot_id: `sha256:${"d".repeat(64)}`,
		}),
	};
	const entry = GraphSnapshot.create(parts, files).toJSON();
	const artifacts = { ...entry.artifacts, "insights.json": "0".repeat(64) };
	expect(() => GraphSnapshot.parse(JSON.stringify({ ...entry, artifacts }), files, parts)).toThrow(
		"Graph entry does not match its inputs or artifacts",
	);
});
