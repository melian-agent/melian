// These packages publish no types. Each declaration names only what npm-source.ts calls, read from the package's source.

declare module "npm-registry-fetch" {
	export type Body = NodeJS.ReadableStream & { destroy(error?: Error): void };
	type Fetch = ((uri: string, options: Record<string, unknown>) => Promise<{ readonly body: Body }>) & {
		pickRegistry(spec: string, options: Record<string, unknown>): string;
	};
	const npmFetch: Fetch;
	export default npmFetch;
}

declare module "npm-package-arg" {
	type Result = {
		readonly type: string;
		readonly registry?: boolean;
		readonly name: string | null;
		readonly escapedName: string;
	};
	function npa(spec: string): Result;
	export default npa;
}

declare module "ssri" {
	export type Integrity = { toString(): string; pickAlgorithm(): string };
	const ssri: { parse(text: string): Integrity | null; checkData(data: Buffer, sri: Integrity): object | false };
	export default ssri;
}

declare module "@npmcli/config" {
	type ConfigData = {
		readonly data: Record<string, unknown>;
		readonly source?: string;
		readonly raw: Record<string, unknown>;
	};
	class Config {
		constructor(options: {
			definitions: unknown;
			shorthands: unknown;
			flatten: unknown;
			nerfDarts: unknown;
			npmPath: string;
			execPath?: string;
			env: NodeJS.ProcessEnv;
			argv: string[];
			cwd: string;
			excludeNpmCwd?: boolean;
			warn: boolean;
		});
		readonly data: Map<string, ConfigData>;
		readonly flat: Record<string, unknown>;
		readonly globalPrefix: string;
		readonly localPrefix: string;
		load(): Promise<void>;
		loadDefaults(): void;
		loadBuiltinConfig(): Promise<void>;
		loadCLI(): void;
		loadEnv(): void;
		loadLocalPrefix(): Promise<void>;
		loadProjectConfig(): Promise<void>;
		loadUserConfig(): Promise<void>;
		loadGlobalConfig(): Promise<void>;
		delete(key: string, where: string): void;
	}
	export default Config;
}

declare module "@npmcli/config/lib/definitions/index.js" {
	const definitions: { definitions: unknown; shorthands: unknown; flatten: unknown; nerfDarts: unknown };
	export default definitions;
}

declare module "@npmcli/config/lib/env-replace.js" {
	function envReplace(text: string, environment: NodeJS.ProcessEnv): string;
	export default envReplace;
}

declare module "ini" {
	const ini: { parse(text: string): Record<string, unknown>; stringify(value: Record<string, unknown>): string };
	export default ini;
}
