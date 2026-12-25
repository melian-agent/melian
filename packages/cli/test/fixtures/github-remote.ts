import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The GitHub address of the repository the fake GitHub's pull request is in. */
export const ownRemote = "git@github.com:melian-agent/example.git";

/**
 * A stand-in for ssh in `directory`, for `GIT_SSH_COMMAND`, that serves the bare repository `remote` whatever git asks
 * for. An `insteadOf` rewrite would serve it too, but `git remote get-url` applies that, and Melian judges what it prints.
 */
export function sshServing(directory: string, remote: string): string {
	const ssh = join(directory, "ssh");
	writeFileSync(
		ssh,
		`#!/bin/sh\ncase "$*" in *git-receive-pack*) exec git receive-pack '${remote}' ;; esac\nexec git upload-pack '${remote}'\n`,
	);
	chmodSync(ssh, 0o755);
	return ssh;
}
