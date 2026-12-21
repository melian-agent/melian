import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { movedPaths } from "@melian-agent/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_COUNT: "0",
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.com",
};
const roots: string[] = [];
// The lookup runs git under the process's environment, so it gets the fixtures' isolation too.
beforeEach(() => {
	for (const name of ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG_COUNT"] as const)
		vi.stubEnv(name, env[name]);
});
afterEach(() => {
	vi.unstubAllEnvs();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const scratch = () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-moved-")));
	roots.push(root);
	return root;
};
const git = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
const body = (name: string) => `${Array.from({ length: 40 }, (_, line) => `${name} line ${line}`).join("\n")}\n`;

// A repository whose first commit holds cart, other and price, and what `before` writes, and whose second moves files
// as `move` does.
function repository(
	move: (root: string) => void,
	before: (root: string) => void = () => {},
): { root: string; from: string; to: string } {
	const root = scratch();
	git(root, "init", "--quiet", "--initial-branch=main");
	mkdirSync(join(root, "src"));
	for (const name of ["cart", "other"]) writeFileSync(join(root, "src", `${name}.ts`), body(name));
	writeFileSync(join(root, "src", "price.ts"), "p1\n");
	before(root);
	git(root, "add", "--all");
	git(root, "commit", "--quiet", "-m", "from");
	const from = git(root, "rev-parse", "HEAD");
	move(root);
	git(root, "add", "--all");
	git(root, "commit", "--quiet", "--allow-empty", "-m", "to");
	return { root, from, to: git(root, "rev-parse", "HEAD") };
}

// A stand-in for git, first on PATH, that runs `script` for the rename lookup and the real git for anything else.
function standIn(script: string) {
	const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const bin = scratch();
	writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" -B "*) ${script} ;; *) exec '${real}' "$@" ;; esac\n`);
	chmodSync(join(bin, "git"), 0o755);
	vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
}

describe("movedPaths", () => {
	it("maps each renamed path to its path now, and nothing else", async () => {
		const { root, from, to } = repository((root) => {
			git(root, "mv", "src/cart.ts", "src/basket.ts");
			writeFileSync(join(root, "src", "price.ts"), "p2\n");
			writeFileSync(join(root, "src", "new.ts"), "n\n");
		});
		expect(await movedPaths(root, to, from, to)).toEqual(new Map([["src/cart.ts", "src/basket.ts"]]));
	});

	it("keeps a byte-order mark that begins a path", async () => {
		const marked = `${String.fromCharCode(0xfeff)}basket.ts`;
		const { root, from, to } = repository((root) => git(root, "mv", "src/cart.ts", marked));
		expect(await movedPaths(root, to, from, to)).toEqual(new Map([["src/cart.ts", marked]]));
	});

	it("reads attributes from the commit it is given, never the checkout", async () => {
		// Git ignores a CR before LF when it weighs text, but not in a file marked binary.
		const lines = (end: string) => Array.from({ length: 40 }, (_, line) => `cart line ${line}${end}`).join("");
		const { root, from, to } = repository(
			(root) => {
				rmSync(join(root, "src", "cart.ts"));
				writeFileSync(join(root, "src", "basket.ts"), lines("\n"));
			},
			(root) => writeFileSync(join(root, "src", "cart.ts"), lines("\r\n")),
		);
		writeFileSync(join(root, ".gitattributes"), "*.ts -diff\n");
		expect(await movedPaths(root, to, from, to)).toEqual(new Map([["src/cart.ts", "src/basket.ts"]]));
		// The head a sighting's run read is the author's too, so attributes it commits change nothing.
		const head = repository(
			(root) => writeFileSync(join(root, ".gitattributes"), "*.ts -diff\n"),
			(root) => writeFileSync(join(root, "src", "cart.ts"), lines("\r\n")),
		);
		git(head.root, "rm", "--quiet", "src/cart.ts");
		writeFileSync(join(head.root, "src", "basket.ts"), lines("\n"));
		git(head.root, "add", "--all");
		git(head.root, "commit", "--quiet", "-m", "later");
		const later = git(head.root, "rev-parse", "HEAD");
		expect(await movedPaths(head.root, head.from, head.to, later)).toEqual(
			new Map([["src/cart.ts", "src/basket.ts"]]),
		);
	});

	it("follows content when a file is renamed away and another renamed into its path", async () => {
		const { root, from, to } = repository((root) => {
			git(root, "mv", "src/cart.ts", "src/basket.ts");
			git(root, "mv", "src/other.ts", "src/cart.ts");
		});
		expect(await movedPaths(root, to, from, to)).toEqual(
			new Map([
				["src/cart.ts", "src/basket.ts"],
				["src/other.ts", "src/cart.ts"],
			]),
		);
	});

	it("pairs a rename at git's 50% threshold and not one past it", async () => {
		// Git scores 17 of 40 lines rewritten as R050, and 18 as no rename.
		const lookup = async (rewritten: number) => {
			const { root, from, to } = repository((root) => {
				git(root, "mv", "src/cart.ts", "src/basket.ts");
				const lines = Array.from(
					{ length: 40 },
					(_, line) => `${line < rewritten ? "rewritten" : "cart"} line ${line}`,
				);
				writeFileSync(join(root, "src", "basket.ts"), `${lines.join("\n")}\n`);
			});
			return movedPaths(root, to, from, to);
		};
		expect(await lookup(17)).toEqual(new Map([["src/cart.ts", "src/basket.ts"]]));
		expect(await lookup(18)).toEqual(new Map());
	});

	it("ignores the clone's diff.orderFile", async () => {
		const { root, from, to } = repository((root) => git(root, "mv", "src/cart.ts", "src/basket.ts"));
		git(root, "config", "diff.orderFile", join(root, "missing-order-file"));
		expect(() => git(root, "diff", "--name-status", from, to)).toThrow();
		expect(await movedPaths(root, to, from, to)).toEqual(new Map([["src/cart.ts", "src/basket.ts"]]));
	});

	it("answers nothing when content is copied away while its old path changes", async () => {
		const { root, from, to } = repository((root) => {
			writeFileSync(join(root, "src", "basket.ts"), body("cart"));
			writeFileSync(join(root, "src", "cart.ts"), `${body("cart")}edit\n`);
		});
		expect(git(root, "diff", "-B", "-M", "-C", "--name-status", from, to)).toBe(
			"C100\tsrc/cart.ts\tsrc/basket.ts\nM\tsrc/cart.ts",
		);
		expect(await movedPaths(root, to, from, to)).toBeUndefined();
	});

	it("answers nothing for a commit the clone does not hold", async () => {
		const { root, to } = repository(() => {});
		expect(await movedPaths(root, to, "e".repeat(40), to)).toBeUndefined();
		expect(await movedPaths(root, to, to, to)).toEqual(new Map());
	});

	it("runs no git for a side that is not a commit ID", async () => {
		const { root, to } = repository(() => {});
		const marker = join(root, "ran");
		standIn(`touch '${marker}'`);
		for (const from of ["--output=/tmp/x", "E".repeat(40), "e".repeat(39), "e".repeat(63), "e".repeat(65)])
			expect(await movedPaths(root, to, from, to)).toBeUndefined();
		expect(await movedPaths(root, to, to, "e".repeat(41))).toBeUndefined();
		expect(await movedPaths(root, "--output=/tmp/x", to, to)).toBeUndefined();
		expect(existsSync(marker)).toBe(false);
		// A SHA-256 repository names commits by 64 digits, so such a side runs git.
		expect(await movedPaths(root, to, "e".repeat(64), to)).toEqual(new Map());
		expect(existsSync(marker)).toBe(true);
	});

	it("answers nothing once git fails or passes its deadline", async () => {
		const { root, from, to } = repository(() => {});
		vi.stubEnv("PATH", scratch());
		expect(await movedPaths(root, to, from, to)).toBeUndefined();
		vi.unstubAllEnvs();
		standIn("exit 1");
		expect(await movedPaths(root, to, from, to)).toBeUndefined();
		standIn("exec sleep 5");
		const started = Date.now();
		expect(await movedPaths(root, to, from, to, 200)).toBeUndefined();
		expect(Date.now() - started).toBeLessThan(4000);
		standIn("exit 0");
		const timers = vi.spyOn(globalThis, "setTimeout");
		try {
			expect(await movedPaths(root, to, from, to)).toEqual(new Map());
			expect(timers.mock.calls.map(([, delay]) => delay)).toContain(30_000);
		} finally {
			timers.mockRestore();
		}
	});

	it("answers nothing once git skips its rename search, past 1,000 candidates on a side", async () => {
		// Each side holds the renamed file and `others` more, none a copy of another, so git weighs (others + 1)².
		const lookup = async (others: number, renameLimit?: string) => {
			const { root, from, to } = repository(
				(root) => {
					git(root, "mv", "src/cart.ts", "src/basket.ts");
					writeFileSync(join(root, "src", "basket.ts"), `${body("cart")}edit\n`);
					rmSync(join(root, "gone"), { recursive: true });
					mkdirSync(join(root, "come"));
					for (let index = 0; index < others; index++)
						writeFileSync(join(root, "come", `${index}`), `come ${index}\n`);
				},
				(root) => {
					mkdirSync(join(root, "gone"));
					for (let index = 0; index < others; index++)
						writeFileSync(join(root, "gone", `${index}`), `gone ${index}\n`);
				},
			);
			if (renameLimit !== undefined) git(root, "config", "diff.renameLimit", renameLimit);
			return movedPaths(root, to, from, to);
		};
		// The clone's own limit does not apply: the lookup sets git's default itself.
		expect(await lookup(2, "1")).toEqual(new Map([["src/cart.ts", "src/basket.ts"]]));
		expect(await lookup(999)).toEqual(new Map([["src/cart.ts", "src/basket.ts"]]));
		expect(await lookup(1000)).toBeUndefined();
		// Anything git says on standard error beside an answer leaves the answer in doubt.
		const { root, from, to } = repository(() => {});
		standIn("printf 'R100\\0a\\0b\\0'; echo note >&2");
		expect(await movedPaths(root, to, from, to)).toBeUndefined();
	});

	it("answers nothing for output it does not read", async () => {
		const { root, from, to } = repository(() => {});
		// An unknown status, one with a letter before or after it, a pair cut short, a copy, a rename with no score, and a
		// status that is not UTF-8 after a whole pair, and a path that is not UTF-8 in one.
		const unread = ["Z\\0a\\0", "ZA\\0a\\0", "AZ\\0a\\0", "R100\\0a\\0", "M\\0a", "C100\\0a\\0b\\0", "R\\0a\\0b\\0"];
		// After a whole rename, a second record cut short or with an unknown status gives no answer, never the first alone.
		unread.push("R100\\0a\\0b\\0R100\\0c\\0", "R100\\0a\\0b\\0Z\\0c\\0");
		for (const output of [...unread, "R100\\0a\\0b\\0\\377\\0x\\0", "R100\\0\\377\\0b\\0"]) {
			standIn(`printf '${output}'`);
			expect(await movedPaths(root, to, from, to), output).toBeUndefined();
		}
		standIn("printf 'M100\\0a\\0R087\\0b\\0c\\0A\\0d\\0D\\0e\\0T\\0f\\0M\\0g\\0'");
		expect(await movedPaths(root, to, from, to)).toEqual(new Map([["b", "c"]]));
	});
});
