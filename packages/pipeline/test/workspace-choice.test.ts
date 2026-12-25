import { describe, expect, it, vi } from "vitest";
import type { WriterTrust } from "../src/checks.ts";
import { DockerAdapter, type DockerRefusal } from "../src/docker-workspace.ts";
import type { SandboxAdapter } from "../src/sandbox-workspace.ts";
import type { WorkspaceRecipe } from "../src/workspace.ts";
import { chooseLinuxAdapter } from "../src/workspace-choice.ts";

const recipe = { image: `docker.io/library/node@sha256:${"a".repeat(64)}`, prepare: [] };
const refusal: DockerRefusal = { cause: "runsc-missing", reason: "Docker's daemon lists no runsc runtime" };

const vouched: WriterTrust = { trusted: true, by: "reviewer" };
const pushed: WriterTrust = { trusted: true, by: "writer" };
const stranger: WriterTrust = { trusted: false, detail: "stranger has read permission" };
const trusted = { writer: vouched, trustWriters: true };
const untrusted = { writer: stranger, trustWriters: true };
const strangerRefused = "the head's code may not run here: stranger has read permission";

function host(answer: DockerRefusal | undefined) {
	const asked = vi.fn(async (_: WorkspaceRecipe) => answer);
	const adapter = { kind: "docker", refusal: asked } as unknown as DockerAdapter;
	const sandboxed = { kind: "sandbox-runtime 0.0.81" } as SandboxAdapter;
	return { docker: vi.fn(async () => adapter), sandbox: vi.fn(async () => sandboxed), adapter, sandboxed, asked };
}

describe("the adapter a Linux workspace opens under", () => {
	describe("where Docker on gVisor is available", () => {
		it.each([
			["a head the reviewer vouched for", vouched, true],
			["a writer's head", pushed, true],
			["a writer's head the policy does not trust", pushed, false],
			["an untrusted head", stranger, true],
		])("is Docker for %s, and sandbox-runtime is never looked for", async (_, writer, trustWriters) => {
			const { docker, sandbox, adapter, asked } = host(undefined);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, writer, trustWriters })).toStrictEqual({
				route: "docker",
				adapter,
			});
			expect(asked.mock.calls).toEqual([[recipe]]);
			expect(sandbox).not.toHaveBeenCalled();
		});
	});

	describe("where Docker on gVisor is not", () => {
		it.each([
			["a head the reviewer vouched for", vouched, false],
			["a writer's head", pushed, true],
		])("falls back to sandbox-runtime for %s, and says why", async (_, writer, trustWriters) => {
			const { docker, sandbox, sandboxed } = host(refusal);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, writer, trustWriters })).toStrictEqual({
				route: "sandbox",
				adapter: sandboxed,
				fallback: refusal,
			});
		});

		it.each([
			["an untrusted head", stranger, true, strangerRefused],
			[
				"a writer's head under trust.writers: false",
				pushed,
				false,
				"the head's code may not run here: trust.writers is false in the repository's policy",
			],
		])("is none for %s, and sandbox-runtime is never looked for", async (_, writer, trustWriters, reason) => {
			const { docker, sandbox } = host(refusal);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, writer, trustWriters })).toStrictEqual({
				route: "none",
				docker: refusal,
				untrusted: reason,
			});
			expect(sandbox).not.toHaveBeenCalled();
		});

		// Finding a286430955203480: Docker's cause was lost when sandbox-runtime could not be set up.
		it("is none, with Docker's cause and its own, when sandbox-runtime cannot be set up", async () => {
			const { docker, sandbox } = host(refusal);
			sandbox.mockRejectedValue(new Error("no git directory"));
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, ...trusted })).toStrictEqual({
				route: "none",
				docker: refusal,
				sandbox: "no git directory",
			});
		});
	});

	it("takes a host with no Docker client as one where Docker is unavailable", async () => {
		const docker = () => DockerAdapter.find({ platform: "linux", paths: [] });
		const { sandbox } = host(undefined);
		expect(await chooseLinuxAdapter({ recipe, docker, sandbox, ...trusted })).toMatchObject({
			route: "sandbox",
			fallback: { cause: "docker-missing" },
		});
		expect(await chooseLinuxAdapter({ recipe, docker, sandbox, ...untrusted })).toMatchObject({
			route: "none",
			docker: { cause: "docker-missing" },
		});
	});

	// Findings 8b498cb25d4bdac5 and ad1ac25abb7d832e: an open rested on an earlier answer, and shared its adapter.
	it("asks the host again for each open, and gives each its own sandbox-runtime adapter", async () => {
		const { docker, sandbox, adapter, asked } = host(refusal);
		sandbox.mockImplementation(async () => ({ kind: "sandbox-runtime 0.0.81" }) as SandboxAdapter);
		const open = () => chooseLinuxAdapter({ recipe, docker, sandbox, ...trusted });
		const [first, second] = [await open(), await open()];
		expect([first, second]).toMatchObject([{ route: "sandbox" }, { route: "sandbox" }]);
		expect((first as { adapter: unknown }).adapter).not.toBe((second as { adapter: unknown }).adapter);
		asked.mockResolvedValue(undefined);
		expect(await open()).toStrictEqual({ route: "docker", adapter });
	});

	describe("with Docker named", () => {
		it("is Docker where it is available, for an untrusted head too", async () => {
			const { docker, sandbox, adapter } = host(undefined);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, named: "docker", ...untrusted })).toStrictEqual({
				route: "docker",
				adapter,
			});
		});

		it.each([
			["a trusted head", trusted],
			["an untrusted one", untrusted],
		])("falls back for no head: %s", async (_, head) => {
			const { docker, sandbox } = host(refusal);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, named: "docker", ...head })).toStrictEqual({
				route: "none",
				docker: refusal,
			});
			expect(sandbox).not.toHaveBeenCalled();
		});
	});

	describe("with sandbox-runtime named", () => {
		it("is sandbox-runtime for a trusted head, never asks Docker, and is no fallback", async () => {
			const { docker, sandbox, sandboxed } = host(undefined);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, named: "sandbox", ...trusted })).toStrictEqual({
				route: "sandbox",
				adapter: sandboxed,
			});
			expect(docker).not.toHaveBeenCalled();
		});

		it("is none for an untrusted head, though Docker could open", async () => {
			const { docker, sandbox } = host(undefined);
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, named: "sandbox", ...untrusted })).toStrictEqual({
				route: "none",
				untrusted: strangerRefused,
			});
			expect(docker).not.toHaveBeenCalled();
			expect(sandbox).not.toHaveBeenCalled();
		});

		it("is none when it cannot be set up, and says why", async () => {
			const { docker, sandbox } = host(undefined);
			sandbox.mockRejectedValue(new Error("no git directory"));
			expect(await chooseLinuxAdapter({ recipe, docker, sandbox, named: "sandbox", ...trusted })).toStrictEqual({
				route: "none",
				sandbox: "no git directory",
			});
		});
	});

	// A host that cannot say whether Docker is there has not said Docker is unavailable.
	it.each(["docker", "asked"] as const)("falls back for no head when the %s step fails", async (step) => {
		const { docker, sandbox, asked } = host(undefined);
		(step === "docker" ? docker : asked).mockRejectedValue(new Error("no space left on device"));
		await expect(chooseLinuxAdapter({ recipe, docker, sandbox, ...trusted })).rejects.toThrow(
			"no space left on device",
		);
		expect(sandbox).not.toHaveBeenCalled();
	});
});
