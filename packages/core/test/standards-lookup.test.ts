import { fitting, listedAs, lookupArgumentBytes, numbered, pageOf, shownLimits } from "@melian-agent/core";
import { describe, expect, it } from "vitest";

const { bytes, lines } = shownLimits;

describe("fitting", () => {
	it("shows rows up to its bound in bytes, newlines counted, and says how many", () => {
		const half = "x".repeat(bytes / 2 - 1);
		expect(fitting([half, `${half}x`])).toEqual({ body: `${half}\n${half}x`, count: 2, cut: false, lineCut: false });
		expect(fitting([half, `${half}xx`])).toEqual({ body: half, count: 1, cut: true, lineCut: false });
		expect(fitting([])).toEqual({ body: "", count: 0, cut: false, lineCut: false });
	});

	it("shows rows up to its bound in lines", () => {
		const rows = Array.from({ length: lines + 1 }, () => "r");
		expect(fitting(rows.slice(1))).toMatchObject({ count: lines, cut: false });
		expect(fitting(rows)).toMatchObject({ count: lines, cut: true, lineCut: false });
	});

	it("cuts a first row too long to show, between two letters and with room for the note", () => {
		expect(fitting(["x".repeat(bytes)])).toMatchObject({ cut: false });
		const kept = bytes - 64;
		expect(fitting(["x".repeat(bytes + 1), "y"])).toEqual({
			body: `${"x".repeat(kept)} [line cut]`,
			count: 1,
			cut: true,
			lineCut: true,
		});
		expect(fitting([`${"x".repeat(kept - 1)}${"\u00e9".repeat(64)}`]).body).toBe(
			`${"x".repeat(kept - 1)} [line cut]`,
		);
	});
});

describe("listedAs", () => {
	it("gives the first of a name, and none to a call past its bound", () => {
		const twins = [{ name: "b" }, { name: "a", at: 1 }, { name: "a", at: 2 }];
		expect(listedAs(twins, { name: "a" })).toBe(twins[1]);
		expect(listedAs(twins, { name: "c" })).toBeUndefined();
		const name = "x".repeat(lookupArgumentBytes - Buffer.byteLength(JSON.stringify({ name: "" })));
		expect(listedAs([{ name }], { name })).toEqual({ name });
		expect(listedAs([{ name: `${name}x` }], { name: `${name}x` })).toBeUndefined();
	});
});

describe("pageOf", () => {
	const content = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n");

	it("numbers each line, and leaves out what follows a last newline", () => {
		expect(numbered("a\nb\n")).toEqual(["1\ta", "2\tb"]);
		expect(numbered("a\n\n")).toEqual(["1\ta", "2\t"]);
		expect(numbered(content).at(0)).toBe(" 1\tline 1");
		expect(numbered(content).at(-1)).toBe("10\tline 10");
	});

	it("numbers and pages from the line the text starts at in its file, and from there when asked for less", () => {
		expect(numbered("a\nb\n", 8)).toEqual(["8\ta", "9\tb"]);
		expect(numbered("a\nb\n", 9)).toEqual([" 9\ta", "10\tb"]);
		expect(pageOf("a\nb\nc", { name: "", startLine: 10, maxLines: 1 }, 9)).toEqual({ body: "10\tb", next: 11 });
		expect(pageOf("a\nb\nc", { name: "", startLine: 11 }, 9)).toEqual({ body: "11\tc" });
		expect(pageOf("a\nb\nc", { name: "", startLine: 1, maxLines: 1 }, 9)).toEqual({ body: " 9\ta", next: 10 });
		expect(pageOf("a\nb\nc", { name: "" }, 9)).toEqual({ body: " 9\ta\n10\tb\n11\tc" });
	});

	it("gives a page from a line, and the line to read on from while more follows", () => {
		expect(pageOf(content, { name: "", startLine: 3, maxLines: 2 })).toEqual({
			body: " 3\tline 3\n 4\tline 4",
			next: 5,
		});
		expect(pageOf(content, { name: "", startLine: 9, maxLines: 1 })).toEqual({ body: " 9\tline 9", next: 10 });
		expect(pageOf(content, { name: "", startLine: 9, maxLines: 2 })).toEqual({ body: " 9\tline 9\n10\tline 10" });
		expect(pageOf(content, { name: "" })).toEqual({ body: numbered(content).join("\n") });
		expect(pageOf("r\n".repeat(lines + 1), { name: "" }).next).toBe(lines + 1);
	});
});
