import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type * as Promises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwedAnswer } from "../src/owed-answer.ts";
import { CliError } from "../src/repository.ts";

// Every handle the plan read opens, so a test can see whether it was closed.
const opened = vi.hoisted(() => [] as { closed: boolean }[]);

vi.mock("node:fs/promises", async (actual) => {
	const real = await actual<typeof Promises>();
	return {
		...real,
		open: async (...args: Parameters<typeof real.open>): Promise<Promises.FileHandle> => {
			const handle = await real.open(...args);
			const entry = { closed: false };
			opened.push(entry);
			const close = handle.close.bind(handle);
			handle.close = async () => {
				entry.closed = true;
				return close();
			};
			return handle;
		},
	};
});

let directory: string;

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), "melian-plan-file-")));
	opened.length = 0;
});

afterEach(() => {
	rmSync(directory, { recursive: true, force: true });
});

// The hash is checked first, against a sha256 no file here has, so only the read decides what happens before it.
const refusal = (path: string) =>
	OwedAnswer.checkPlan(
		{ changeset: {} as never, source: {} as never, plan: { path, sha256: "a".repeat(64) } },
		[],
	).then(
		() => new Error("accepted"),
		(error: unknown) => error as Error,
	);
const check = async (path: string) => (await refusal(path)).message;

describe("reading a plan file", () => {
	it("refuses a plan that is not there, or that a link points past, naming it and the reason", async () => {
		const missing = join(directory, "missing.json");
		const link = join(directory, "link.json");
		symlinkSync(missing, link);
		for (const path of [missing, link]) {
			const error = await refusal(path);
			expect(error).toBeInstanceOf(CliError);
			expect(error.message).toBe(`the plan at ${path} cannot be read: ENOENT`);
		}
	});

	it("closes the plan's handle once it has read the bytes", async () => {
		const path = join(directory, "plan.json");
		writeFileSync(path, "{}");
		expect(await check(path)).toContain("hashes to");
		expect(opened).toEqual([{ closed: true }]);
	});

	it("closes the plan's handle when it refuses a file that is not regular", async () => {
		const path = join(directory, "plan-device.json");
		symlinkSync("/dev/null", path);
		expect(await check(path)).toContain("is not a regular file");
		expect(opened).toEqual([{ closed: true }]);
	});
});
