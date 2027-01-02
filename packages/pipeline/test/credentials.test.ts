import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { NamedCredential } from "@melian-agent/core";
import {
	CredentialError,
	createReviewModels,
	MelianCredentialStore,
	PiCredentialStore,
	PiCredentialsError,
	piAuthPath,
	piCredentialStore,
	planInputs,
	providersWithCredentials,
	unlockCredentials,
} from "@melian-agent/pipeline";
import { createFakeModels } from "@melian-agent/pipeline/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as harnessApi from "../src/harness.ts";
import { hasCredentials, modelsOf } from "../src/models.ts";

let dir: string;
let authPath: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "melian-credentials-"));
	authPath = join(dir, "auth.json");
	vi.stubEnv("ANTHROPIC_API_KEY", undefined);
	vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", undefined);
	vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
	vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
	vi.stubEnv("OPENAI_API_KEY", undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

function store(credentials: unknown): void {
	writeFileSync(authPath, JSON.stringify(credentials));
}

describe("piAuthPath", () => {
	it("follows PI_CODING_AGENT_DIR, expanding a leading tilde, and defaults to ~/.pi/agent", () => {
		expect(piAuthPath({})).toBe(join(homedir(), ".pi", "agent", "auth.json"));
		expect(piAuthPath({ PI_CODING_AGENT_DIR: "/srv/pi" })).toBe("/srv/pi/auth.json");
		expect(piAuthPath({ PI_CODING_AGENT_DIR: "~/agents/pi" })).toBe(join(homedir(), "agents", "pi", "auth.json"));
	});
});

describe("piCredentialStore", () => {
	it("reads what pi /login saved, afresh on every call", async () => {
		const credentials = piCredentialStore(authPath);
		expect(await credentials.read("anthropic")).toBeUndefined();
		store({ anthropic: { type: "api_key", key: "sk-ant-stored" } });
		expect(await credentials.read("anthropic")).toEqual({ type: "api_key", key: "sk-ant-stored" });
		expect(await credentials.list()).toEqual([{ providerId: "anthropic", type: "api_key" }]);
	});

	it("treats a key Pi would run or expand as absent", async () => {
		store({ anthropic: { type: "api_key", key: "!op read secret" }, openai: { type: "api_key", key: "$OPENAI" } });
		const credentials = piCredentialStore(authPath);
		expect(await credentials.read("anthropic")).toBeUndefined();
		expect(await credentials.read("openai")).toBeUndefined();
	});

	it("never writes", async () => {
		store({});
		const credentials = piCredentialStore(authPath);
		const error = await credentials
			.modify("anthropic", async () => ({ type: "api_key", key: "new" }))
			.catch((e) => e);
		console.log("DBG", error, (error as Error).cause);
		expect(error).toBeInstanceOf(PiCredentialsError);
		expect(error).toMatchObject({ code: "readOnly", path: authPath });
		await expect(credentials.delete("anthropic")).rejects.toThrow(PiCredentialsError);
	});

	it("names the file when it is not a credential store", async () => {
		writeFileSync(authPath, "{not json");
		await expect(piCredentialStore(authPath).read("anthropic")).rejects.toMatchObject({ code: "invalid" });
		store({ anthropic: { type: "password", value: "x" } });
		await expect(piCredentialStore(authPath).read("anthropic")).rejects.toMatchObject({
			code: "invalid",
			path: authPath,
		});
	});
});

describe("createReviewModels", () => {
	it("authenticates a provider from Pi's store with no environment variable set", async () => {
		const models = modelsOf(createReviewModels({ authPath }));
		expect(await models.checkAuth("anthropic")).toBeUndefined();
		store({ anthropic: { type: "api_key", key: "sk-ant-stored" } });
		expect(await models.checkAuth("anthropic")).toMatchObject({ type: "api_key" });
	});

	it("falls back to the environment when the store has nothing for a provider", async () => {
		vi.stubEnv("OPENAI_API_KEY", "sk-env");
		expect(await modelsOf(createReviewModels({ authPath })).checkAuth("openai")).toMatchObject({ type: "api_key" });
	});

	it("takes CLAUDE_CODE_OAUTH_TOKEN for an unset ANTHROPIC_OAUTH_TOKEN, ahead of ANTHROPIC_API_KEY", async () => {
		const apiKey = async () => (await modelsOf(createReviewModels({ authPath })).getAuth("anthropic"))?.auth.apiKey;
		vi.stubEnv("ANTHROPIC_API_KEY", "fake-api-key");
		expect(await apiKey()).toBe("fake-api-key");
		vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "fake-claude-code-token");
		expect(await apiKey()).toBe("fake-claude-code-token");
		vi.stubEnv("ANTHROPIC_OAUTH_TOKEN", "fake-anthropic-token");
		expect(await apiKey()).toBe("fake-anthropic-token");
		store({ anthropic: { type: "api_key", key: "fake-stored-key" } });
		expect(await apiKey()).toBe("fake-stored-key");
	});

	it("treats an expired login as absent, so the environment or the next model applies", async () => {
		store({ anthropic: { type: "oauth", access: "old", refresh: "rotating", expires: 0 } });
		expect(await piCredentialStore(authPath).read("anthropic")).toBeUndefined();
		expect(await modelsOf(createReviewModels({ authPath })).checkAuth("anthropic")).toBeUndefined();
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-env");
		expect(await modelsOf(createReviewModels({ authPath })).checkAuth("anthropic")).toMatchObject({
			type: "api_key",
		});
	});

	it("treats a login inside pi-ai's refresh window as absent, since using it would need a refresh", async () => {
		store({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 4 * 60_000 } });
		expect(await piCredentialStore(authPath).read("anthropic")).toBeUndefined();
		expect(await modelsOf(createReviewModels({ authPath })).checkAuth("anthropic")).toBeUndefined();
		store({ anthropic: { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 6 * 60_000 } });
		expect(await piCredentialStore(authPath).read("anthropic")).toBeUndefined();
	});

	it("serves a login that has not expired", async () => {
		const live = { type: "oauth", access: "a", refresh: "r", expires: Date.now() + 3_600_000 };
		store({ anthropic: live });
		expect(await piCredentialStore(authPath).read("anthropic")).toEqual(live);
	});

	it("keeps the credential file's text out of a parse error", async () => {
		writeFileSync(authPath, '{"anthropic": {"type": "api_key", "key": "sk-ant-secret" oops}}');
		const error = (await piCredentialStore(authPath)
			.read("anthropic")
			.catch((e: unknown) => e)) as Error;
		console.log("DBG", error, (error as Error).cause);
		expect(error).toBeInstanceOf(PiCredentialsError);
		expect(JSON.stringify({ message: error.message, cause: String(error.cause) })).not.toContain("sk-ant");
	});
});

describe("MelianCredentialStore", () => {
	const named = (
		name: string,
		provider: string,
		value: NamedCredential["value"],
		file = "/home/me/.config/melian/secrets.yaml",
	): NamedCredential => ({ name, provider, type: "api_key", value, file });

	it("reads Codex expiries without running commands or revealing login text", async () => {
		const pi = new PiCredentialStore(authPath);
		const marker = join(dir, "ran");
		const provider = "openai-codex";
		const token = (text: string) => `header.${Buffer.from(text).toString("base64url")}.signature`;
		const key = token('{"exp":123}');
		const env = { LOGIN: token('{"exp":456}'), EMPTY: "" };
		const names = [
			named("other", "anthropic", { kind: "literal", key }),
			named("missing", provider, { kind: "env", variable: "UNSET" }),
			named("empty", provider, { kind: "env", variable: "EMPTY" }),
			named("action", provider, { kind: "env", variable: "LOGIN" }),
			named("saved", provider, { kind: "literal", key }),
			named("command", provider, { kind: "command", command: `touch "${marker}"` }),
		];
		store({ [provider]: { type: "oauth", access: token('{"exp":789}'), refresh: "private", expires: 0 } });
		expect(await pi.codexExpiries(names, env)).toEqual([
			{ source: "missing in /home/me/.config/melian/secrets.yaml", expiry: "environment variable unset or empty" },
			{ source: "empty in /home/me/.config/melian/secrets.yaml", expiry: "environment variable unset or empty" },
			{ source: "action in /home/me/.config/melian/secrets.yaml", expiry: 456000 },
			{ source: "saved in /home/me/.config/melian/secrets.yaml", expiry: 123000 },
			{ source: "command in /home/me/.config/melian/secrets.yaml", expiry: "doctor does not run login commands" },
			{ source: "Pi", expiry: 789000 },
		]);
		expect(existsSync(marker)).toBe(false);
		store({ [provider]: { type: "api_key", key } });
		expect(await pi.codexExpiries([], {})).toEqual([]);
		store({});
		expect(await pi.codexExpiries([], {})).toEqual([]);
		writeFileSync(authPath, "broken private file");
		expect(await pi.codexExpiries([], {})).toEqual([{ source: "Pi", expiry: "unreadable login store" }]);
	});

	it("reads Codex expiries only from own environment variables", async () => {
		const pi = new PiCredentialStore(authPath);
		const login = named("empty", "openai-codex", { kind: "env", variable: "constructor" }, "user");
		expect(await pi.codexExpiries([login], {})).toEqual([
			{ source: "empty in user", expiry: "environment variable unset or empty" },
		]);
	});

	it("keeps Codex expiries beyond thirty days and distinguishes escaped names and files", async () => {
		const now = 1_800_000_000_000;
		vi.spyOn(Date, "now").mockReturnValue(now);
		const expires = now + 31 * 24 * 3_600_000;
		const key = `e30.${Buffer.from(JSON.stringify({ exp: expires / 1000 })).toString("base64url")}.signature`;
		const logins = ["local\nfile", "user"].map((file) =>
			named("same\nname", "openai-codex", { kind: "literal", key }, file),
		);
		expect(await new PiCredentialStore(authPath).codexExpiries(logins, {})).toEqual([
			{ source: "same\\u000aname in local\\u000afile", expiry: expires },
			{ source: "same\\u000aname in user", expiry: expires },
		]);
	});

	it("reads Codex expiries before a final line break as routing does", async () => {
		const expires = Math.floor(Date.now() / 1000) + 3600;
		const key = `e30.${Buffer.from(JSON.stringify({ exp: expires })).toString("base64url")}.signature\n`;
		const login = named("login", "openai-codex", { kind: "literal", key }, "user");
		const pi = new PiCredentialStore(authPath);
		const credentials = new MelianCredentialStore([login], () => ({ apiKey: false, oauth: true }), pi, {});
		expect(await credentials.read("openai-codex")).toMatchObject({ expires: expires * 1000 });
		expect(await pi.codexExpiries([login], {})).toEqual([{ source: "login in user", expiry: expires * 1000 }]);
	});

	it("reports unknown Codex expiries without guessing dates or quoting malformed input", async () => {
		const pi = new PiCredentialStore(authPath);
		const read = async (key: string) =>
			(await pi.codexExpiries([named("login", "openai-codex", { kind: "literal", key })], {}))[0]?.expiry;
		const valid = Buffer.from('{"exp":1}').toString("base64url");
		for (const key of [
			"opaque",
			`a.${valid}`,
			`a.${valid}.b.c`,
			`.${valid}.x`,
			`!a.${valid}.x`,
			`a.${valid}!.x`,
			`a.${valid}.?`,
			"a.bad.x",
		])
			expect(await read(key)).toBe("unreadable token");
		for (const text of ["null", "1", "{}", '{"exp":"private"}'])
			expect(await read(`a.${Buffer.from(text).toString("base64url")}.z`)).toBe("no numeric expiry");
		expect(await read(`a.${Buffer.from('{"exp":1e99}').toString("base64url")}.z`)).toBe("invalid date");
	});

	it("resolves a command bearer through checkAuth and getAuth with its JWT expiry and account claim", async () => {
		const exp = Math.floor(Date.now() / 1000) + 3600;
		const claims = { exp, "https://api.openai.com/auth": { chatgpt_account_id: "test-account" } };
		const token = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
		const marker = join(dir, "bearer-ran");
		const credential = named("codex-login", "fake-oauth", {
			kind: "command",
			command: `echo run >> ${marker}; printf '%s' '${token}'`,
		});
		const fake = createFakeModels({ provider: "fake-oauth", auth: "oauth", credentials: [credential], authPath });
		expect((await planInputs(fake.review)).credentials["fake-oauth"]).toBe(`codex-login in ${credential.file}`);
		expect(existsSync(marker)).toBe(false);
		expect(await fake.models.checkAuth("fake-oauth")).toMatchObject({ type: "oauth" });
		expect(await fake.models.getAuth("fake-oauth", { minOAuthValidityMs: 10 * 60_000 })).toMatchObject({
			auth: { apiKey: token },
		});
		const store = new MelianCredentialStore(
			[{ ...credential, value: { kind: "literal", key: token } }],
			() => ({ apiKey: false, oauth: true }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await store.read("fake-oauth")).toEqual({
			type: "oauth",
			access: token,
			refresh: "",
			expires: exp * 1000,
		});
		expect(await store.list()).toEqual([{ providerId: "fake-oauth", type: "oauth" }]);
		const bearer = (await fake.models.getAuth("fake-oauth"))!.auth.apiKey!;
		expect(JSON.parse(Buffer.from(bearer.split(".")[1]!, "base64url").toString("utf8"))).toMatchObject(claims);
		expect(readFileSync(marker, "utf8")).toBe("run\n");
		const refresh = vi.spyOn(fake.provider.provider.auth.oauth!, "refresh");
		await expect(fake.models.getAuth("fake-oauth", { minOAuthValidityMs: 2 * 3_600_000 })).rejects.toMatchObject({
			code: "auth",
		});
		expect(refresh).not.toHaveBeenCalled();
		expect(fake.provider.state.callCount).toBe(0);
	});

	it("resolves a named OAuth-only credential through createReviewModels and the collection's provider registry", async () => {
		const credential = named("login", "fake-oauth", { kind: "literal", key: "named-bearer" });
		let fake: ReturnType<typeof createFakeModels> | undefined;
		vi.spyOn(harnessApi, "createProviderModels").mockImplementation((credentialStore) => {
			fake = createFakeModels({ provider: "fake-oauth", auth: "oauth", credentialStore });
			return fake.models;
		});
		const review = createReviewModels({ authPath, credentials: [credential] });
		const models = modelsOf(review);
		expect(models.getProvider("fake-oauth")?.auth.apiKey).toBeUndefined();
		expect(models.getProvider("fake-oauth")?.auth.oauth).toBeDefined();
		expect((await planInputs(review)).credentials["fake-oauth"]).toBe(`login in ${credential.file}`);
		await unlockCredentials(review, ["fake-oauth"]);
		expect(await models.checkAuth("fake-oauth")).toMatchObject({ type: "oauth" });
		expect(await models.getAuth("fake-oauth")).toMatchObject({ auth: { apiKey: "named-bearer" } });
		expect(fake!.provider.state.callCount).toBe(0);
	});

	it("rejects an expired command bearer at unlock, while planning runs no command", async () => {
		const token = `e30.${Buffer.from(JSON.stringify({ exp: 1 })).toString("base64url")}.signature`;
		const marker = join(dir, "expired-command-ran");
		const credential = named("expired-login", "fake-oauth", {
			kind: "command",
			command: `touch ${marker}; printf '%s' '${token}'`,
		});
		store({
			"fake-oauth": { type: "oauth", access: "pi-token", refresh: "pi-refresh", expires: Date.now() + 3_600_000 },
		});
		const fake = createFakeModels({ provider: "fake-oauth", auth: "oauth", credentials: [credential], authPath });
		expect((await planInputs(fake.review)).credentials["fake-oauth"]).toBe(`expired-login in ${credential.file}`);
		expect(existsSync(marker)).toBe(false);
		await expect(unlockCredentials(fake.review, ["fake-oauth"])).rejects.toMatchObject({
			code: "tokenExpired",
			credential: credential.name,
			file: credential.file,
			message: `credential expired-login in ${credential.file}: its token has expired; refresh it with the tool that owns it`,
		});
		expect(fake.provider.state.callCount).toBe(0);
	});

	describe("hasCredentials", () => {
		it("counts a named command credential without running the command", async () => {
			const marker = join(dir, "has-credentials-ran");
			const credential = named("vault", "fake-key", {
				kind: "command",
				command: `touch ${marker}; printf key-value`,
			});
			const fake = createFakeModels({ provider: "fake-key", credentials: [credential], authPath });
			expect(await hasCredentials(fake.review, "fake-key")).toBe(true);
			expect(existsSync(marker)).toBe(false);
		});

		it("counts Pi's login for a provider no named credential covers", async () => {
			store({ "fake-key": { type: "api_key", key: "pi-key" } });
			const fake = createFakeModels({ provider: "fake-key", credentials: [], authPath });
			expect(await hasCredentials(fake.review, "fake-key")).toBe(true);
		});

		it("is false for a provider with no credential anywhere", async () => {
			const fake = createFakeModels({ provider: "fake-key", credentials: [], authPath });
			expect(await hasCredentials(fake.review, "fake-key")).toBe(false);
		});

		it("raises the store's error, naming the file, when Pi's auth.json is corrupt", async () => {
			writeFileSync(authPath, "{");
			const fake = createFakeModels({ provider: "fake-key", credentials: [], authPath });
			const error = await hasCredentials(fake.review, "fake-key").catch((caught: unknown) => caught);
			expect((error as Error).message).toContain(authPath);
			expect((error as Error).cause).toBeInstanceOf(PiCredentialsError);
		});
	});

	it("keeps API keys for a provider that also accepts OAuth", async () => {
		const credential = named("key", "fake-key", { kind: "command", command: "printf fake-key-value" });
		const store = new MelianCredentialStore(
			[credential],
			() => ({ apiKey: true, oauth: true }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await store.read("fake-key")).toEqual({ type: "api_key", key: "fake-key-value" });
		expect(await store.list()).toEqual([{ providerId: "fake-key", type: "api_key" }]);
		const fake = createFakeModels({ provider: "fake-key", credentials: [credential], authPath });
		expect(await fake.models.checkAuth("fake-key")).toMatchObject({ type: "api_key" });
		expect(await fake.models.getAuth("fake-key")).toMatchObject({ auth: { apiKey: "fake-key-value" } });
	});

	it.each([
		"opaque",
		`e30.${Buffer.from('{"exp":-1e999}').toString("base64url")}.signature`,
		"e30.not-json.signature",
		"e30.eyJleHAiOiJvb3BzIn0.signature",
	])("gives %s a rolling hour on every read, including after the first lease cutoff", async (token) => {
		vi.useFakeTimers();
		const now = 1_800_000_000_000;
		vi.setSystemTime(now);
		const credential = named("bearer", "fake-oauth", { kind: "literal", key: token });
		const store = new MelianCredentialStore(
			[credential],
			() => ({ apiKey: false, oauth: true }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await store.read("fake-oauth")).toEqual({
			type: "oauth",
			access: token,
			refresh: "",
			expires: now + 3_600_000,
		});
		for (const minutes of [1, 53, 54, 120]) {
			vi.setSystemTime(now + minutes * 60_000);
			expect(await store.read("fake-oauth")).toMatchObject({ expires: Date.now() + 3_600_000 });
		}
	});

	it.each([30, 31, 3650])(
		"bounds a JWT claim %i days ahead to 30 days, otherwise using a rolling lease",
		async (days) => {
			vi.useFakeTimers();
			const now = 1_800_000_000_000;
			vi.setSystemTime(now);
			const expires = now + days * 24 * 3_600_000;
			const token = `e30.${Buffer.from(JSON.stringify({ exp: expires / 1000 })).toString("base64url")}.signature`;
			const credential = named("bearer", "fake-oauth", { kind: "literal", key: token });
			const credentials = new MelianCredentialStore(
				[credential],
				() => ({ apiKey: false, oauth: true }),
				new PiCredentialStore(authPath),
				{},
			);
			expect(await credentials.read("fake-oauth")).toMatchObject({
				expires: days === 30 ? expires : now + 3_600_000,
			});
			vi.setSystemTime(now + 54 * 60_000);
			expect(await credentials.read("fake-oauth")).toMatchObject({
				expires: days === 30 ? expires : Date.now() + 3_600_000,
			});
		},
	);

	it.each([0, 4, 6, 7, 8])(
		"only serves a JWT with %i minutes left outside the seven-minute cutoff",
		async (minutes) => {
			vi.useFakeTimers();
			const now = 1_800_000_000_000;
			vi.setSystemTime(now);
			const token = `e30.${Buffer.from(JSON.stringify({ exp: now / 1000 + minutes * 60 })).toString("base64url")}.signature`;
			const credential = named("bearer", "fake-oauth", { kind: "literal", key: token });
			const fake = createFakeModels({ provider: "fake-oauth", auth: "oauth", credentials: [credential], authPath });
			const present = minutes > 7;
			expect((await fake.models.checkAuth("fake-oauth")) !== undefined).toBe(present);
			expect((await fake.models.getAuth("fake-oauth")) !== undefined).toBe(present);
			expect((await planInputs(fake.review)).credentials["fake-oauth"] !== undefined).toBe(present);
		},
	);

	it.each([false, true])("uses a fresh second bearer after a stale first, with Pi present: %s", async (piPresent) => {
		const now = Date.now();
		const token = (minutes: number) =>
			`e30.${Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + minutes * 60 })).toString("base64url")}.signature`;
		const fresh = token(60);
		if (piPresent)
			store({
				"fake-oauth": { type: "oauth", access: "pi-login", refresh: "pi-refresh", expires: now + 3_600_000 },
			});
		const credentials = new MelianCredentialStore(
			[
				named("clone", "fake-oauth", { kind: "literal", key: token(6) }, "/clone/melian.secrets.yaml"),
				named("user", "fake-oauth", { kind: "literal", key: fresh }),
			],
			() => ({ apiKey: false, oauth: true }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await credentials.read("fake-oauth")).toMatchObject({ type: "oauth", access: fresh });
		expect(await credentials.describe("fake-oauth")).toBe("user in /home/me/.config/melian/secrets.yaml");
		expect(await credentials.list()).toEqual([{ providerId: "fake-oauth", type: "oauth" }]);
	});

	it("falls back to Pi's usable login after exhausting unusable named bearers", async () => {
		const now = Date.now();
		const token = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + 6 * 60 })).toString("base64url")}.signature`;
		const pi = { type: "oauth", access: "pi-login", refresh: "pi-refresh", expires: now + 3_600_000 };
		store({ "fake-oauth": pi });
		const fake = createFakeModels({
			provider: "fake-oauth",
			auth: "oauth",
			authPath,
			credentials: [named("stale", "fake-oauth", { kind: "literal", key: token })],
		});
		expect(await fake.models.checkAuth("fake-oauth")).toMatchObject({ type: "oauth" });
		expect(await fake.models.getAuth("fake-oauth")).toMatchObject({ auth: { apiKey: "pi-login" } });
		expect((await planInputs(fake.review)).credentials["fake-oauth"]).toBe(`Pi's login in ${authPath}`);
	});

	it("never counts a named credential for a provider without auth and refuses it when building review models", async () => {
		const credential = named("unused", "fake-no-auth", { kind: "command", command: "exit 3" });
		const fake = createFakeModels({ provider: "fake-no-auth", auth: "none", credentials: [credential], authPath });
		expect((await planInputs(fake.review)).credentials).toEqual({});
		expect(await fake.models.checkAuth("fake-no-auth")).toBeUndefined();
		vi.spyOn(harnessApi, "createProviderModels").mockReturnValue(fake.models);
		expect(() => createReviewModels({ authPath, credentials: [credential] })).toThrow(
			expect.objectContaining({
				code: "unsupportedAuth",
				message: `credential unused in ${credential.file} names the provider fake-no-auth, which accepts neither API keys nor OAuth tokens`,
			}),
		);
	});

	it("reads a named credential before Pi's store, and Pi's store when the named one's variable is unset", async () => {
		store({ anthropic: { type: "api_key", key: "sk-ant-stored" } });
		const credentials = new MelianCredentialStore(
			[named("work", "anthropic", { kind: "env", variable: "WORK_ANTHROPIC_KEY" })],
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await credentials.read("anthropic")).toEqual({ type: "api_key", key: "sk-ant-stored" });
		expect(await credentials.describe("anthropic")).toBe(`Pi's login in ${authPath}`);

		const set = new MelianCredentialStore(
			credentials.named,
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{
				WORK_ANTHROPIC_KEY: "sk-ant-work",
			},
		);
		expect(await set.read("anthropic")).toEqual({ type: "api_key", key: "sk-ant-work" });
		expect(await set.describe("anthropic")).toBe("work in /home/me/.config/melian/secrets.yaml");
		expect(await set.list()).toEqual([{ providerId: "anthropic", type: "api_key" }]);
	});

	it("takes the first named credential of a provider that is present, in file order", async () => {
		const credentials = new MelianCredentialStore(
			[
				named("unset", "openai", { kind: "env", variable: "UNSET_KEY" }),
				named("pinned", "openai", { kind: "literal", key: "sk-literal" }),
			],
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await credentials.read("openai")).toEqual({ type: "api_key", key: "sk-literal" });
	});

	it("runs a command source once, at first use, and never when only asked where a credential comes from", async () => {
		const counter = join(dir, "runs");
		const credentials = new MelianCredentialStore(
			[named("vault", "openai", { kind: "command", command: `echo run >> ${counter}; printf ' sk-from-vault\\n'` })],
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await credentials.describe("openai")).toBe("vault in /home/me/.config/melian/secrets.yaml");
		expect(existsSync(counter)).toBe(false);
		expect(await credentials.read("openai")).toEqual({ type: "api_key", key: "sk-from-vault" });
		expect(await credentials.read("openai")).toEqual({ type: "api_key", key: "sk-from-vault" });
		expect(readFileSync(counter, "utf8")).toBe("run\n");
	});

	it("names the credential and its file when a command fails or prints nothing, and never what it printed", async () => {
		const failing = new MelianCredentialStore(
			[
				named(
					"vault",
					"openai",
					{ kind: "command", command: "echo sk-leaked; exit 3" },
					"/clone/melian.secrets.yaml",
				),
			],
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{},
		);
		const error = await failing.read("openai").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(CredentialError);
		expect(error).toMatchObject({ code: "commandFailed", credential: "vault", file: "/clone/melian.secrets.yaml" });
		expect((error as Error).message).toBe("credential vault in /clone/melian.secrets.yaml: its command failed (3)");
		const empty = new MelianCredentialStore(
			[named("vault", "openai", { kind: "command", command: "true" })],
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{},
		);
		expect(await empty.read("openai").catch((e: unknown) => e)).toMatchObject({ code: "noValue" });
	});

	it("says a command that prints more than any key would is too large, not slow", async () => {
		const credentials = new MelianCredentialStore(
			[
				named(
					"vault",
					"openai",
					{ kind: "command", command: "head -c 100000 /dev/zero" },
					"/clone/melian.secrets.yaml",
				),
			],
			() => ({ apiKey: true, oauth: false }),
			new PiCredentialStore(authPath),
			{},
		);
		const error = await credentials.read("openai").catch((e: unknown) => e);
		expect((error as Error).message).toBe(
			"credential vault in /clone/melian.secrets.yaml: its command printed more than 64 KiB",
		);
	});

	it("names an unknown provider escaped, so a secrets file cannot write to the terminal", () => {
		const forged = named("typo\u001b[2J", "antropic\u001b]0;pwned\u0007", { kind: "literal", key: "k" });
		const error = (() => {
			try {
				createReviewModels({ authPath, credentials: [forged] });
			} catch (caught) {
				return caught as Error;
			}
			throw new Error("expected createReviewModels to refuse the credential");
		})();
		expect(error).toMatchObject({ code: "unknownProvider" });
		expect(error.message).not.toMatch(/[\u001b\u0007]/);
		expect(error.message).toContain("names the provider antropic\\u001b]0;pwned\\u0007");
	});

	it("refuses a named credential for a provider the catalogue does not know", () => {
		expect(() =>
			createReviewModels({ authPath, credentials: [named("typo", "antropic", { kind: "literal", key: "k" })] }),
		).toThrow(
			expect.objectContaining({
				code: "unknownProvider",
				message:
					"credential typo in /home/me/.config/melian/secrets.yaml names the provider antropic, which Melian's model catalogue does not know",
			}),
		);
	});

	it("resolves a review's models from a named credential before the provider's environment variable", async () => {
		vi.stubEnv("OPENAI_API_KEY", "sk-env");
		const models = createReviewModels({
			authPath,
			credentials: [named("pinned", "openai", { kind: "literal", key: "sk-named" })],
		});
		const { credentials } = await planInputs(models);
		expect(credentials.openai).toBe("pinned in /home/me/.config/melian/secrets.yaml");
		expect(await modelsOf(models).getAuth("openai")).toMatchObject({ auth: { apiKey: "sk-named" } });
		await unlockCredentials(models, ["openai", "anthropic"]);
	});

	it("names a command credential as the source when building a plan, and never runs its command", async () => {
		const marker = join(dir, "ran");
		const models = createReviewModels({
			authPath,
			credentials: [named("vault", "openai", { kind: "command", command: `touch ${marker}; echo sk-key` })],
		});
		const { credentials } = await planInputs(models);
		expect(credentials.openai).toBe("vault in /home/me/.config/melian/secrets.yaml");
		expect(await providersWithCredentials(models)).toContain("openai");
		expect(existsSync(marker)).toBe(false);
	});

	it("names an environment variable pi-ai found as the source, and lists catalogue models", async () => {
		vi.stubEnv("OPENAI_API_KEY", "sk-env");
		const { catalog, credentials } = await planInputs(createReviewModels({ authPath }));
		expect(credentials.openai).toBe("OPENAI_API_KEY");
		expect(credentials.anthropic).toBeUndefined();
		expect(catalog.find((model) => model.provider === "openai" && model.id === "gpt-5.5")).toMatchObject({
			name: "GPT-5.5",
			reasoning: true,
		});
	});
});
