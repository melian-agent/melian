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
		"ssh://evil.example#@github.com/acme/app",
		"evil.example#@github.com:acme/app",
	])("refuses %s, whose host is not plainly github.com", (url) => {
		expect(() => parseGitHubRemote(url)).toThrow(GitHubError);
	});

	it.each([
		"https://user@github.com/acme/app",
		"https://oauth2:token@github.com/acme/app",
		"http://github.com/acme/app.git",
	])("reads %s, whose user info names no other host", (url) => {
		expect(parseGitHubRemote(url)).toEqual({ owner: "acme", repo: "app" });
	});

	it("reads an http or https remote only where the URL standard names github.com as its host", () => {
		const read = [
			"https://github.com/acme/app",
			"https://user@github.com/acme/app",
			"https://oauth2:token@github.com/acme/app",
			"https://GitHub.com/acme/app",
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
		expect(read.length).toBeGreaterThan(0);
		expect(read.filter((url) => new URL(url).hostname !== "github.com")).toEqual([]);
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
