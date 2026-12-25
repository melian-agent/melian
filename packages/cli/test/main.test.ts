import { ComparisonAdjudication } from "@melian-agent/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Io } from "../src/commands.ts";
import * as commands from "../src/commands.ts";
import * as comparison from "../src/compare.ts";
import * as readiness from "../src/doctor.ts";
import { main } from "../src/main.ts";

function output() {
	return { cwd: "/unused", env: {}, color: false, stdout: vi.fn(), stderr: vi.fn() } satisfies Io;
}

describe("comparison arguments", () => {
	it.each([
		[["main...feature"], []],
		[["#7"], []],
		[["#7", "--from", "github"], [{ kind: "github", login: "coderabbitai[bot]" }]],
		[["#7", "--from", "github:octocat"], [{ kind: "github", login: "octocat" }]],
		[["#7", "--from", "file:review.json"], [{ kind: "file", path: "review.json" }]],
		[
			["main...feature", "--from", "file:a.json", "--from", "file:b.json"],
			[
				{ kind: "file", path: "a.json" },
				{ kind: "file", path: "b.json" },
			],
		],
	])("passes the target and all sources: %j", async (args, sources) => {
		const io = output();
		const compare = vi.spyOn(comparison, "compare").mockResolvedValue(0);
		try {
			expect(await main(["compare", ...(args as string[])], io)).toBe(0);
			expect(compare).toHaveBeenCalledExactlyOnceWith(io, args[0], sources, undefined);
		} finally {
			compare.mockRestore();
		}
	});

	it("passes --round on a range whose name ends like a pull request", async () => {
		const io = output();
		const compare = vi.spyOn(comparison, "compare").mockResolvedValue(0);
		try {
			expect(await main(["compare", "main...fix#7", "--round", "range-0123456789abcdef.r1"], io)).toBe(0);
			expect(compare).toHaveBeenCalledExactlyOnceWith(io, "main...fix#7", [], "range-0123456789abcdef.r1");
		} finally {
			compare.mockRestore();
		}
	});

	it.each(["match", "unmatch"])("passes a hand %s with both finding IDs", async (action) => {
		const io = output();
		const match = vi.spyOn(comparison, "matchByHand").mockResolvedValue(0);
		try {
			expect(await main(["compare", action, "#7", "a".repeat(16), "b".repeat(16)], io)).toBe(0);
			expect(match).toHaveBeenCalledExactlyOnceWith(
				io,
				"#7",
				{ external: "a".repeat(16), melian: "b".repeat(16) },
				action === "match",
				undefined,
			);
		} finally {
			match.mockRestore();
		}
	});

	it.each([
		[[], "compare takes one range or pull request"],
		[["match", "#7", "a".repeat(16)], "an external ID, and a Melian ID"],
		[["unmatch", "#7", "a".repeat(16), "b".repeat(16), "extra"], "an external ID, and a Melian ID"],
		[["match", "#7", "bad", "b".repeat(16)], "bad is not a finding ID"],
		[["unmatch", "#7", "a".repeat(16), "bad"], "bad is not a finding ID"],
		[["main...feature", "--from", "github"], 'name it as "#12"'],
		[["#7", "--from", "github:"], "--from takes github"],
		[["#7", "--from", "file:"], "--from takes github"],
	])("refuses invalid arguments: %j", async (args, message) => {
		const io = output();
		expect(await main(["compare", ...args], io)).toBe(64);
		expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining(message));
	});

	it.each([
		[["review"], "review takes one range or pull request"],
		[
			["findings", "#7", "--expect-base", "f".repeat(40)],
			"--expect-base and --expect-head are only available for review",
		],
		[
			["findings", "#7", "--expect-head", "f".repeat(40)],
			"--expect-base and --expect-head are only available for review",
		],
	])("refuses a review option it cannot use: %j", async (args, message) => {
		const io = output();
		expect(await main(args, io)).toBe(64);
		expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining(message));
	});

	it.each([new Error("bad\u001b[2J"), "bad\u001b[2J"])(
		"prints a rejected value as visible text: %j",
		async (failure) => {
			const io = output();
			const compare = vi.spyOn(comparison, "compare").mockRejectedValue(failure);
			try {
				expect(await main(["compare", "main...feature"], io)).toBe(1);
				expect(io.stderr).toHaveBeenCalledExactlyOnceWith("melian: bad\\u001b[2J\n");
			} finally {
				compare.mockRestore();
			}
		},
	);
});

describe("a failure with a numeric code", () => {
	it("reports a child-process exit status as a message, not a crash", async () => {
		const io = output();
		const compare = vi
			.spyOn(comparison, "compare")
			.mockRejectedValue(Object.assign(new Error("git exited"), { code: 128 }));
		try {
			expect(await main(["compare", "main...feature"], io)).toBe(1);
			expect(io.stderr).toHaveBeenCalledExactlyOnceWith("melian: git exited\n");
		} finally {
			compare.mockRestore();
		}
	});
});

describe("comparison report arguments", () => {
	const id = "a".repeat(16);

	it.each([
		[["--since", "2026-01-31"], { since: "2026-01-31" }],
		[["--since", "2026-01-01T00:00:00+10:00"], { since: "2026-01-01T00:00:00+10:00" }],
		[["--last", "5"], { last: 5 }],
		[[], {}],
	])("passes the stats filter %j", async (args, options) => {
		const io = output();
		const stats = vi.spyOn(comparison, "comparisonStats").mockResolvedValue(0);
		try {
			expect(await main(["compare", "stats", ...args], io)).toBe(0);
			expect(stats).toHaveBeenCalledExactlyOnceWith(io, options);
		} finally {
			stats.mockRestore();
		}
	});

	it.each([
		[["stats", "--since", "2026"], "--since takes an ISO date"],
		[["stats", "--since", "2026-1-5"], "--since takes an ISO date"],
		[["stats", "--since", "2026-02-31"], "--since takes an ISO date"],
		[["stats", "--since", "2026-02-31T00:00:00Z"], "--since takes an ISO date"],
		[["stats", "--since", "2026-04-31T12:00:00+10:00"], "--since takes an ISO date"],
		[["stats", "--since", "yesterday"], "--since takes an ISO date"],
		[["stats", "--since", "Jan 1 2026 PST"], "--since takes an ISO date"],
		[["stats", "--last", "0"], "--last takes a positive integer"],
		[["stats", "--last", "99999999999999999999"], "--last takes a positive integer"],
		[["stats", "--since", "2026-01-01", "--last", "1"], "--since or --last, not both"],
		[["stats", "#7"], "compare stats takes no target"],
		[["backlog", "#7"], "compare backlog takes no target"],
		[["adjudicate", "#7"], "compare adjudicate takes a range or pull request and a finding ID"],
		[["adjudicate", "#7", id, "extra"], "compare adjudicate takes a range or pull request and a finding ID"],
		[["adjudicate", "#7", "xyz", "--verdict", "valid"], "a finding ID is 16 hex digits"],
		[["adjudicate", "#7", id], "adjudication needs valid fields"],
	])("refuses %j", async (args, message) => {
		const io = output();
		expect(await main(["compare", ...args], io)).toBe(64);
		expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining(message));
	});

	it("passes the backlog format and the export options through", async () => {
		const io = output();
		const backlog = vi.spyOn(comparison, "comparisonBacklog").mockResolvedValue(0);
		const exported = vi.spyOn(comparison, "exportComparison").mockResolvedValue(0);
		try {
			await main(["compare", "backlog", "--markdown"], io);
			await main(["compare", "backlog"], io);
			expect(backlog.mock.calls).toEqual([
				[io, true],
				[io, false],
			]);
			await main(["compare", "export", "#7", "--json", "--out", "record.json"], io);
			await main(["compare", "export", "#7"], io);
			expect(exported.mock.calls).toEqual([
				[io, "#7", { json: true, out: "record.json" }],
				[io, "#7", { json: false }],
			]);
		} finally {
			backlog.mockRestore();
			exported.mockRestore();
		}
	});

	it("passes an adjudication's fields through, and lets a failure that is not a refusal escape", async () => {
		const io = output();
		const adjudicate = vi.spyOn(comparison, "adjudicateComparison").mockResolvedValue(0);
		try {
			await main(["compare", "adjudicate", "#7", id, "--verdict", "valid", "--reason", "no-owner"], io);
			expect(adjudicate).toHaveBeenCalledExactlyOnceWith(
				io,
				"#7",
				id,
				{
					verdict: "valid",
					by: "CLI",
					at: expect.any(String),
					reason: "no-owner",
				},
				undefined,
			);
			const failure = new TypeError("not a refusal");
			const create = vi.spyOn(ComparisonAdjudication, "create").mockImplementation(() => {
				throw failure;
			});
			try {
				expect(await main(["compare", "adjudicate", "#7", id, "--verdict", "valid"], io)).toBe(1);
				expect(io.stderr).toHaveBeenCalledWith("melian: not a refusal\n");
			} finally {
				create.mockRestore();
			}
		} finally {
			adjudicate.mockRestore();
		}
	});
});

describe("the --trust-head flag", () => {
	it.each([
		[["review", "#7"], false],
		[["review", "#7", "--trust-head"], true],
	])("passes the reviewer's word to the review only when given: %j", async (args, trustHead) => {
		const io = output();
		const review = vi.spyOn(commands, "review").mockResolvedValue(0);
		try {
			expect(await main(args as string[], io)).toBe(0);
			expect(review).toHaveBeenCalledExactlyOnceWith(io, "#7", {
				rerun: false,
				notes: false,
				walkthrough: true,
				trustHead,
				cold: false,
			});
		} finally {
			review.mockRestore();
		}
	});
});

describe("the --cold flag", () => {
	it.each([
		[["review", "#7"], false],
		[["review", "#7", "--cold"], true],
	])("asks the review for a cold mutation run only when given: %j", async (args, cold) => {
		const io = output();
		const review = vi.spyOn(commands, "review").mockResolvedValue(0);
		try {
			expect(await main(args as string[], io)).toBe(0);
			expect(review).toHaveBeenCalledExactlyOnceWith(io, "#7", {
				rerun: false,
				notes: false,
				walkthrough: true,
				trustHead: false,
				cold,
			});
		} finally {
			review.mockRestore();
		}
	});
});

describe("the --notes flag", () => {
	it.each([
		[["review", "#7"], false],
		[["review", "#7", "--notes"], true],
	])("asks the review for lens notes only when given: %j", async (args, notes) => {
		const io = output();
		const review = vi.spyOn(commands, "review").mockResolvedValue(0);
		try {
			expect(await main(args as string[], io)).toBe(0);
			expect(review).toHaveBeenCalledExactlyOnceWith(io, "#7", {
				rerun: false,
				notes,
				walkthrough: true,
				trustHead: false,
				cold: false,
			});
		} finally {
			review.mockRestore();
		}
	});
});

describe("review JSON and model arguments", () => {
	it.each([new Error("before\u001b[2J"), "before\u001b[2J"])(
		"prints a JSON failure before the command writes: %s",
		async (failure) => {
			const io = output();
			const review = vi.spyOn(commands, "review").mockRejectedValue(failure);
			try {
				expect(await main(["review", "main", "--json"], io)).toBe(2);
				expect(io.stdout).toHaveBeenCalledTimes(1);
				expect(JSON.parse(io.stdout.mock.calls[0]![0] as string)).toEqual({
					error: { message: "before\u001b[2J" },
					telemetry: null,
				});
			} finally {
				review.mockRestore();
			}
		},
	);
	it("keeps text errors out of JSON mode", async () => {
		const io = output();
		const review = vi.spyOn(commands, "review").mockRejectedValue(new Error("before storage"));
		try {
			expect(await main(["review", "main"], io)).toBe(2);
			expect(io.stdout).not.toHaveBeenCalled();
		} finally {
			review.mockRestore();
		}
	});
	it.each([{ flags: [] }, { flags: ["--model", "faux/chosen"] }])(
		"passes only an explicit model override: %j",
		async ({ flags }) => {
			const io = output();
			const review = vi.spyOn(commands, "review").mockResolvedValue(0);
			try {
				expect(await main(["review", "main", ...flags], io)).toBe(0);
				const options = review.mock.calls[0]![2];
				if (flags.length === 0) expect(options).not.toHaveProperty("model");
				else expect(options.model).toBe("faux/chosen");
			} finally {
				review.mockRestore();
			}
		},
	);
});

describe("doctor's --workspace", () => {
	function onPlatform(platform: string) {
		const real = Object.getOwnPropertyDescriptor(process, "platform")!;
		Object.defineProperty(process, "platform", { ...real, value: platform });
		const doctor = vi.spyOn(readiness, "doctor").mockResolvedValue(0);
		onTestFinished(() => {
			Object.defineProperty(process, "platform", real);
			doctor.mockRestore();
		});
		return doctor;
	}

	it.each([
		["linux", ["--workspace", "docker"], { workspace: "docker" }],
		["linux", ["--workspace", "sandbox"], { workspace: "sandbox" }],
		["linux", [], {}],
		["darwin", ["--workspace", "container"], {}],
		["darwin", [], {}],
	])("on %s, takes %j", async (platform, args, options) => {
		const doctor = onPlatform(platform);
		const io = output();
		expect(await main(["doctor", ...args], io)).toBe(0);
		expect(doctor.mock.calls).toEqual([[io, options]]);
	});

	it.each([
		["linux", ["doctor", "--workspace", "container"], "--workspace takes docker or sandbox on Linux, not container"],
		["linux", ["doctor", "--workspace", ""], "--workspace takes docker or sandbox on Linux, not "],
		["darwin", ["doctor", "--workspace", "docker"], "--workspace takes container off Linux, not docker"],
		["linux", ["review", "a...b", "--workspace", "docker"], "--workspace is only available for doctor"],
	])("on %s, refuses %j", async (platform, args, message) => {
		const doctor = onPlatform(platform);
		const io = output();
		expect(await main(args, io)).toBe(64);
		expect(io.stderr).toHaveBeenCalledWith(`melian: ${message}\n`);
		expect(doctor).not.toHaveBeenCalled();
	});
});
