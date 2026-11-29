import { codeVersion, melianInstall } from "./code-version.ts";

// The build a task was created on: the code version of the producer it runs, and the digest of Melian's install. Absent
// from a task an older Melian created.
export type BuiltBy = { readonly code?: string; readonly packages?: string };

export function builtBy(producer: string): { code: string; packages: string } {
	return { code: codeVersion(producer), packages: melianInstall().digest };
}

// Builds share a store, so one can resume a task another created, and what it recorded would sit under the other's key.
// A task an older Melian created records no build, so it is never this one's.
export function builtHere(producer: string, built: BuiltBy): boolean {
	return built.code === codeVersion(producer) && built.packages === melianInstall().digest;
}
