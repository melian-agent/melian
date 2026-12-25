import { describe, expect, it, vi } from "vitest";
import type { WriterTrust } from "../src/checks.ts";
import { DockerAdapter, type DockerRefusal } from "../src/docker-workspace.ts";
import type { SandboxAdapter } from "../src/sandbox-workspace.ts";
import type { WorkspaceRecipe } from "../src/workspace.ts";
import { LinuxAdapters } from "../src/workspace-choice.ts";

const recipe = { image: `docker.io/library/node@sha256:${"a".repeat(64)}`, prepare: [] };
const refusal: DockerRefusal = { cause: "runsc-missing", reason: "Docker's daemon lists no runsc runtime" };
const sandbox = { kind: "sandbox-runtime 0.0.81" } as SandboxAdapter;

const vouched: WriterTrust = { trusted: true, by: "reviewer" };
const pushed: WriterTrust = { trusted: true, by: "writer" };
const stranger: WriterTrust = { trusted: false, detail: "stranger has read permission" };

function dockerThat(answer: DockerRefusal | undefined) {
	const asked = vi.fn(async (_: WorkspaceRecipe) => answer);
	return { adapter: { kind: "docker", refusal: asked } as unknown as DockerAdapter, asked };
}

function host(answer: DockerRefusal | undefined) {
	const { adapter, asked } = dockerThat(answer);
	return { docker: vi.fn(async () => adapter), sandbox: vi.fn(async () => sandbox), adapter, asked };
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
			const adapters = await LinuxAdapters.ask({ recipe, docker, sandbox });
			expect(adapters.choose({ writer, trustWriters })).toStrictEqual({ route: "docker", adapter });
			expect(asked.mock.calls).toEqual([[recipe]]);
			expect(sandbox).not.toHaveBeenCalled();
		});
	});

	describe("where Docker on gVisor is not", () => {
		it.each([
			["a head the reviewer vouched for", vouched, false],
			["a writer's head", pushed, true],
		])("falls back to sandbox-runtime for %s, and says why", async (_, writer, trustWriters) => {
			const adapters = await LinuxAdapters.ask({ recipe, ...host(refusal) });
			expect(adapters.choose({ writer, trustWriters })).toStrictEqual({
				route: "sandbox",
				adapter: sandbox,
				fallback: refusal,
			});
		});

		it.each([
			["an untrusted head", stranger, true, "the head's code may not run here: stranger has read permission"],
			[
				"a writer's head under trust.writers: false",
				pushed,
				false,
				"the head's code may not run here: trust.writers is false in the repository's policy",
			],
		])("is none for %s", async (_, writer, trustWriters, untrusted) => {
			const adapters = await LinuxAdapters.ask({ recipe, ...host(refusal) });
			expect(adapters.choose({ writer, trustWriters })).toStrictEqual({ route: "none", docker: refusal, untrusted });
		});
	});

	it("takes a host with no Docker client as one where Docker is unavailable", async () => {
		const docker = () => DockerAdapter.find({ platform: "linux", paths: [] });
		const adapters = await LinuxAdapters.ask({ recipe, docker, sandbox: async () => sandbox });
		expect(adapters.choose({ writer: vouched, trustWriters: true })).toMatchObject({
			route: "sandbox",
			fallback: { cause: "docker-missing" },
		});
		expect(adapters.choose({ writer: stranger, trustWriters: true })).toMatchObject({
			route: "none",
			docker: { cause: "docker-missing" },
		});
	});

	it("asks the host once, however many heads it chooses for", async () => {
		const { docker, sandbox, asked } = host(refusal);
		const adapters = await LinuxAdapters.ask({ recipe, docker, sandbox });
		for (const writer of [vouched, pushed, stranger]) adapters.choose({ writer, trustWriters: true });
		expect([docker, sandbox, asked].map((each) => each.mock.calls.length)).toEqual([1, 1, 1]);
	});

	describe("with Docker named", () => {
		it("is Docker where it is available, for an untrusted head too", async () => {
			const { docker, sandbox, adapter } = host(undefined);
			const adapters = await LinuxAdapters.ask({ recipe, docker, sandbox, named: "docker" });
			expect(adapters.choose({ writer: stranger, trustWriters: true })).toStrictEqual({ route: "docker", adapter });
		});

		it("falls back for no head", async () => {
			const { docker, sandbox } = host(refusal);
			const adapters = await LinuxAdapters.ask({ recipe, docker, sandbox, named: "docker" });
			expect(adapters.choose({ writer: vouched, trustWriters: true })).toStrictEqual({
				route: "none",
				docker: refusal,
			});
			expect(adapters.choose({ writer: stranger, trustWriters: true })).toStrictEqual({
				route: "none",
				docker: refusal,
				untrusted: "the head's code may not run here: stranger has read permission",
			});
			expect(sandbox).not.toHaveBeenCalled();
		});
	});

	describe("with sandbox-runtime named", () => {
		it("is sandbox-runtime for a trusted head, never asks Docker, and is no fallback", async () => {
			const { docker, sandbox: found, asked } = host(undefined);
			const adapters = await LinuxAdapters.ask({ recipe, docker, sandbox: found, named: "sandbox" });
			expect(adapters.choose({ writer: vouched, trustWriters: true })).toStrictEqual({
				route: "sandbox",
				adapter: sandbox,
			});
			expect(docker).not.toHaveBeenCalled();
			expect(asked).not.toHaveBeenCalled();
		});

		it("is none for an untrusted head, though Docker could open", async () => {
			const adapters = await LinuxAdapters.ask({ recipe, ...host(undefined), named: "sandbox" });
			expect(adapters.choose({ writer: stranger, trustWriters: true })).toStrictEqual({
				route: "none",
				untrusted: "the head's code may not run here: stranger has read permission",
			});
		});
	});

	// A host that cannot say whether Docker is there has not said Docker is unavailable.
	it.each(["docker", "asked"] as const)("falls back for no head when the %s step fails", async (step) => {
		const { docker, sandbox, asked } = host(undefined);
		(step === "docker" ? docker : asked).mockRejectedValue(new Error("no space left on device"));
		await expect(LinuxAdapters.ask({ recipe, docker, sandbox })).rejects.toThrow("no space left on device");
		expect(sandbox).not.toHaveBeenCalled();
	});
});
