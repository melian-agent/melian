import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitHubError, parseGitHubRemote, resolveGitHubToken } from "@melian-agent/github";
import { describe, expect, it } from "vitest";

describe("parseGitHubRemote", () => {
	it.each([
		"https://github.com/melian-agent/melian.git",
		"https://github.com/melian-agent/melian",
		"https://user@github.com/melian-agent/melian.git/",
		"git@github.com:melian-agent/melian.git",
		"ssh://git@github.com/melian-agent/melian.git",
		"ssh://git@github.com:22/melian-agent/melian",
	])("reads %s", (url) => {
		expect(parseGitHubRemote(url)).toEqual({ owner: "melian-agent", repo: "melian" });
	});

	it("keeps a dot in a repository's name", () => {
		expect(parseGitHubRemote("git@github.com:owner/site.github.io.git")).toEqual({
			owner: "owner",
			repo: "site.github.io",
		});
	});

	it("drops one .git suffix, as GitHub does, so a repository named app.git is not app", () => {
		expect(parseGitHubRemote("https://github.com/acme/app.git.git")).toEqual({ owner: "acme", repo: "app.git" });
		expect(parseGitHubRemote("git@github.com:acme/app.git.git")).toEqual({ owner: "acme", repo: "app.git" });
	});

	it("never puts a remote's credentials in its error", () => {
		expect(() => parseGitHubRemote("https://oauth2:secret-token@ghe.example.com/o/r")).toThrow(
			"https://ghe.example.com/o/r is not a github.com repository",
		);
	});

	// Git ends the host at the first `#`, `?` or `/`, and URL parsers disagree on a backslash, so each spelling below
	// connects somewhere other than github.com, or somewhere no one can say.
	it.each([
		"https://evil.example#@github.com/acme/app",
		"https://evil.example?@github.com/acme/app",
		"https://evil.example/@github.com/acme/app",
		"https://evil.example\\@github.com/acme/app",
		"https://a@evil.example@github.com/acme/app",
		"https://evil.example:b#@github.com/acme/app",
		"https://evil.example:b?@github.com/acme/app",
		"https://evil.example:b/@github.com/acme/app",
		"https://evil.example:b\\@github.com/acme/app",
		"ssh://evil.example#@github.com/acme/app",
		"evil.example#@github.com:acme/app",
		"evil.example:x@github.com:acme/app",
		"ssh://evil.example%2F@github.com/acme/app",
		"[evil.example]@github.com:acme/app",
		"ssh://a%40evil.example@github.com/acme/app",
		"git://evil.example%2F@github.com/acme/app",
		"https://jane%00@github.com/acme/app",
		"https://jane%1f@github.com/acme/app",
		"https://jane%7F@github.com/acme/app",
		"https://jane%7f@github.com/acme/app",
		"https://jane:p%0A@github.com/acme/app",
		"https://jane%4@github.com/acme/app",
		"https://jane%zz@github.com/acme/app",
		"-oProxyCommand=x@github.com:acme/app",
		"ssh://-oProxyCommand=x@github.com/acme/app",
		"-x@github.com:acme/app",
		"ssh://-x@github.com/acme/app",
		"https://-x@github.com/acme/app",
		"ssh://a:b%2F@github.com/acme/app",
		"ssh://a:b@github.com/acme/app",
	])("refuses %s, whose host is not plainly github.com", (url) => {
		expect(() => parseGitHubRemote(url)).toThrow(GitHubError);
	});

	it.each([
		"https://user@github.com/acme/app",
		"https://oauth2:token@github.com/acme/app",
		"https://x-access-token:ghs_A1b2.C3~d-4@github.com/acme/app",
		"https://jane%40corp.example:p%40ss%2Fw%20rd@github.com/acme/app",
		"http://%6Aane:%7e@github.com/acme/app",
		"https://github.com:443/acme/app",
		"git://user:token@github.com/acme/app",
		"http://github.com/acme/app.git",
		"git@github.com:acme/app",
		"ssh://git@github.com/acme/app",
		"ssh://git@github.com:22/acme/app",
	])("reads %s, whose user info names no other host", (url) => {
		expect(parseGitHubRemote(url)).toEqual({ owner: "acme", repo: "app" });
	});

	it("reads an http or https remote only where the URL standard names github.com as its host", () => {
		const read = [
			"https://github.com/acme/app",
			"https://user@github.com/acme/app",
			"https://oauth2:token@github.com/acme/app",
			"https://GitHub.com/acme/app",
			"https://jane%40corp.example:p%40ss@github.com/acme/app",
			"https://evil.example%2F@github.com/acme/app",
			"https://a:b%2Fevil.example@github.com/acme/app",
			"https://evil.example%23@github.com/acme/app",
			"https://github.com:443/acme/app.git/",
			"http://github.com/acme/app",
			"https://evil.example#@github.com/acme/app",
			"https://evil.example?@github.com/acme/app",
			"https://evil.example\\@github.com/acme/app",
			"https://a@evil.example@github.com/acme/app",
		].filter((url) => {
			try {
				parseGitHubRemote(url);
				return true;
			} catch {
				return false;
			}
		});
		expect(read).toContain("https://evil.example%2F@github.com/acme/app");
		expect(read.filter((url) => new URL(url).hostname !== "github.com")).toEqual([]);
	});

	// Git is the authority on where an ssh remote connects: a stand-in ssh records the host git hands it.
	it("reads an ssh remote only where git hands ssh github.com as its host", () => {
		const scratch = mkdtempSync(join(tmpdir(), "melian-ssh-host-"));
		try {
			const ssh = join(scratch, "ssh");
			const seen = join(scratch, "seen");
			writeFileSync(ssh, `#!/bin/sh\nprintf '%s\\n' "$@" > '${seen}'\nexit 1\n`);
			chmodSync(ssh, 0o755);
			const grid = [
				"git@github.com:acme/app",
				"ssh://git@github.com/acme/app",
				"ssh://git@github.com:22/acme/app",
				"github.com:acme/app",
				"user.name~x@github.com:acme/app",
				"evil.example:x@github.com:acme/app",
				"ssh://evil.example%2F@github.com/acme/app",
				"[evil.example]@github.com:acme/app",
				"ssh://a%40evil.example@github.com/acme/app",
				"ssh://evil.example#@github.com/acme/app",
				"evil.example#@github.com:acme/app",
				"evil.example?@github.com:acme/app",
				"evil.example\\@github.com:acme/app",
				"a@evil.example@github.com:acme/app",
				"-oProxyCommand=x@github.com:acme/app",
				"ssh://-oProxyCommand=x@github.com/acme/app",
				"-x@github.com:acme/app",
				"ssh://-x@github.com/acme/app",
				"ssh://a:b%2F@github.com/acme/app",
				"ssh://a:b@github.com/acme/app",
			];
			const hosts = grid
				.filter((url) => {
					try {
						parseGitHubRemote(url);
						return true;
					} catch {
						return false;
					}
				})
				.map((url) => {
					rmSync(seen, { force: true });
					try {
						execFileSync("git", ["ls-remote", "--end-of-options", url], {
							env: {
								...process.env,
								GIT_SSH_COMMAND: ssh,
								GIT_CONFIG_GLOBAL: "/dev/null",
								GIT_CONFIG_NOSYSTEM: "1",
								GIT_CONFIG_COUNT: "0",
							},
							stdio: "ignore",
						});
					} catch {}
					const args = (() => {
						try {
							return readFileSync(seen, "utf8").trimEnd().split("\n");
						} catch {
							return [];
						}
					})();
					// The host is the argument before the remote command git asks ssh to run.
					return [url, args.at(-2)];
				});
			expect(
				hosts.filter(([, host]) => !/^(?:[A-Za-z0-9._~][A-Za-z0-9._~-]*@)?github\.com$/.test(host ?? "")),
			).toEqual([]);
			expect(hosts.map(([url]) => url)).toEqual(grid.slice(0, 5));
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});

	it.each([
		"oauth2:secret-token@github.com:acme/app",
		"ssh://oauth2:secret-token@github.com/acme/app",
		"https://oauth2:secret/token@github.com/acme/app",
		"https://jane@corp.example:secret-token@github.com/acme/app",
		"oauth2:secret/token@ghe.example.com:acme/app",
		"https://oauth2:secret\ntoken@ghe.example.com/acme/app",
	])("never puts the user info of %s in its error, whatever its form", (url) => {
		expect(() => parseGitHubRemote(url)).toThrow(GitHubError);
		expect(() => parseGitHubRemote(url)).toThrow(
			/^(?!.*(?:secret|token|oauth2|jane)).* is not a github\.com repository$/,
		);
	});

	it("names a refused remote on one line, by its scheme and host", () => {
		expect(() => parseGitHubRemote("\thttps://oauth2:secret-token@ghe.example.com/o/r\n")).toThrow(
			/^https:\/\/ghe\.example\.com\/o\/r is not a github\.com repository$/,
		);
	});

	it("keeps a refused remote's scheme in its error, in any case", () => {
		expect(() => parseGitHubRemote("HTTPS://oauth2:secret-token@ghe.example.com/o/r")).toThrow(
			/^HTTPS:\/\/ghe\.example\.com\/o\/r is not a github\.com repository$/,
		);
	});

	it("never puts the user info of a remote it refuses for its host in its error", () => {
		const error = (() => {
			try {
				parseGitHubRemote("https://oauth2:secret-token#@github.com/acme/app");
			} catch (caught) {
				return caught as Error;
			}
		})();
		expect(error).toBeInstanceOf(GitHubError);
		expect(error?.message).not.toContain("secret-token");
		expect(error?.message).not.toContain("oauth2");
	});

	it("refuses another host or a path that is not owner and repository", () => {
		for (const url of ["git@gitlab.com:owner/repo.git", "https://github.com/owner", "/srv/repo.git"]) {
			expect(() => parseGitHubRemote(url)).toThrow(GitHubError);
		}
	});
});

describe("resolveGitHubToken", () => {
	const gh = (token?: string) => () => Promise.resolve(token);

	it("prefers GITHUB_TOKEN, then GH_TOKEN, then gh's login", async () => {
		expect(await resolveGitHubToken({ GITHUB_TOKEN: "a", GH_TOKEN: "b" }, gh("c"))).toEqual({
			token: "a",
			source: "GITHUB_TOKEN",
		});
		expect(await resolveGitHubToken({ GH_TOKEN: "b" }, gh("c"))).toEqual({ token: "b", source: "GH_TOKEN" });
		expect(await resolveGitHubToken({ GITHUB_TOKEN: " " }, gh("c"))).toEqual({ token: "c", source: "gh" });
	});

	it("finds none when nothing is set and gh has no login", async () => {
		expect(await resolveGitHubToken({}, gh())).toBeUndefined();
	});
});
