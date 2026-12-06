import { lensVersionParts } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

const hash = "0123456789ab";

describe("lensVersionParts", () => {
	it("reads a version 1 lens task's version, which names no level", () => {
		expect(lensVersionParts(hash)).toEqual({ hash, planner: false });
	});

	it("reads a run's version at its level", () => {
		expect(lensVersionParts(`${hash}@deep`)).toEqual({ hash, level: "deep", planner: false });
	});

	it("reads a probing planner's version", () => {
		expect(lensVersionParts(`${hash}@careful@planner`)).toEqual({ hash, level: "careful", planner: true });
	});

	it.each([
		["a hash one digit short", `${hash.slice(1)}@deep`],
		["a hash one digit long", `${hash}0@deep`],
		["an unknown level", `${hash}@thorough`],
		["a role with no level", `${hash}@planner`],
		["a role that is not the planner's", `${hash}@deep@prober`],
		["a part after the role", `${hash}@deep@planner@planner`],
		["an empty level", `${hash}@`],
	])("refuses %s", (_, version) => {
		expect(lensVersionParts(version)).toBeUndefined();
	});
});
