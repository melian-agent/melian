import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DesignSections, designFileLimits, designIndexLimits } from "@melian-agent/decisions";
import { describe, expect, it, vi } from "vitest";
import { gitIn, removeDirectory, temporaryDirectory, writeFiles } from "../../core/test/fixtures/repo.ts";
import { MarkdownDocument } from "../src/markdown.ts";

type Expected = { expected: string; error?: never } | { expected?: never; error: { code: string; message?: string } };
type SectionCase = Expected &
	(
		| { kind: "headings"; files: { path: string; content: string }[] }
		| {
				kind: "revision";
				files: Record<string, string>;
				head?: Record<string, string>;
				remove?: string[];
				worktree?: Record<string, string>;
				symlink?: { path: string; target: string };
				revision?: string;
		  }
	);

type Pair = readonly [name: string, positive: SectionCase, negative: SectionCase];
const policy: SectionCase = {
	kind: "headings",
	files: [{ path: "docs/design.md", content: "## Policy" }],
	expected: "docs/design.md:1 — Policy",
};
const tables: { name: string; cases: Pair[] }[] = [
	{
		name: "destination forms",
		cases: [
			[
				"split file",
				section(
					"# Design\r\n[Trust](design/trust.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"relative split file",
				section(
					"# Design\r\n[Trust](./design/trust.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](./design/trust.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"relative package",
				section(
					"# Design\r\n[Trust](../packages/core/design.md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "packages/core/design.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\npackages/core/design.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](../packages/core/design.md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section packages/core/design.md is absent" },
				),
			],
			[
				"title",
				section(
					'# Design\r\n[Trust](design/trust.md#writer-trust "Writer policy")\n\n[unused]: missing.md#ignored\n',
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					'# Design\r\n[Trust](design/trust.md#writer-trust "Writer policy")\n\n[unused]: missing.md#ignored\n',
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"colon in later segment",
				section(
					"# Design\r\n[Trust](design/writer:trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer:trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer:trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer:trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer:trust.md is absent" },
				),
			],
			[
				"angle brackets",
				section(
					'# Design\r\n[Trust](<design/writer trust.md> "Writer policy")\n\n[unused]: missing.md#ignored\n',
					{ "docs/design/writer trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer trust.md:1 — Writer trust",
				),
				section(
					'# Design\r\n[Trust](<design/writer trust.md> "Writer policy")\n\n[unused]: missing.md#ignored\n',
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer trust.md is absent" },
				),
			],
			[
				"balanced parentheses",
				section(
					"# Design\r\n[Trust](design/trust(writer).md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust(writer).md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust(writer).md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust(writer).md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust(writer).md is absent" },
				),
			],
			[
				"escaped parentheses",
				section(
					"# Design\r\n[Trust](design/trust\\(writer\\).md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust(writer).md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust(writer).md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust\\(writer\\).md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust(writer).md is absent" },
				),
			],
			[
				"ignored destination: #writer-trust",
				policy,
				section("# Design\n[Trust](#writer-trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: design.md#writer-trust",
				policy,
				section("# Design\n[Trust](design.md#writer-trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: https://example.com/design/missing.md#policy",
				policy,
				section(
					"# Design\n[Trust](https://example.com/design/missing.md#policy)\n",
					{},
					"docs/design.md:1 — Design",
				),
			],
			[
				"ignored destination: https://example.com/design/missing%ZZ.md#policy",
				policy,
				section(
					"# Design\n[Trust](https://example.com/design/missing%ZZ.md#policy)\n",
					{},
					"docs/design.md:1 — Design",
				),
			],
			[
				"ignored destination: //example.com/design/missing.md#policy",
				policy,
				section("# Design\n[Trust](//example.com/design/missing.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: //example.com/design/missing%ZZ.md#policy",
				policy,
				section("# Design\n[Trust](//example.com/design/missing%ZZ.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: //host/path.md#policy",
				policy,
				section("# Design\n[Trust](//host/path.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: //localhost/path.md#policy",
				policy,
				section("# Design\n[Trust](//localhost/path.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: //melian-repository/path.md#policy",
				policy,
				section("# Design\n[Trust](//melian-repository/path.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: mailto:trust.md#policy",
				policy,
				section("# Design\n[Trust](mailto:trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: data:trust.md#policy",
				policy,
				section("# Design\n[Trust](data:trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: javascript:trust.md#policy",
				policy,
				section("# Design\n[Trust](javascript:trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: C:/trust.md#policy",
				policy,
				section("# Design\n[Trust](C:/trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: HTTPS://host/trust.md#policy",
				policy,
				section("# Design\n[Trust](HTTPS://host/trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: https://melian-repository/design/trust.md#policy",
				policy,
				section(
					"# Design\n[Trust](https://melian-repository/design/trust.md#policy)\n",
					{},
					"docs/design.md:1 — Design",
				),
			],
			[
				"ignored destination: file:///elsewhere/trust.md#policy",
				policy,
				section("# Design\n[Trust](file:///elsewhere/trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: file:design/trust.md#policy",
				policy,
				section("# Design\n[Trust](file:design/trust.md#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: file://melian-repository/docs/design/trust.md#policy",
				policy,
				section(
					"# Design\n[Trust](file://melian-repository/docs/design/trust.md#policy)\n",
					{},
					"docs/design.md:1 — Design",
				),
			],
			[
				"ignored destination: missing.md",
				policy,
				section("# Design\n[Trust](missing.md)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored destination: design/missing.txt#policy",
				policy,
				section("# Design\n[Trust](design/missing.txt#policy)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"invalid destination: https://[invalid]/trust.md#policy",
				policy,
				section("[Trust](https://[invalid]/trust.md#policy)\n", {}, { code: "invalid", message: "invalid URL" }),
			],
			[
				"invalid destination: design/trust%ZZ.md#policy",
				policy,
				section("[Trust](design/trust%ZZ.md#policy)\n", {}, { code: "invalid", message: "invalid URI encoding" }),
			],
			[
				"invalid destination: design/trust%C3.md#policy",
				policy,
				section("[Trust](design/trust%C3.md#policy)\n", {}, { code: "invalid", message: "invalid URI encoding" }),
			],
			[
				"invalid destination: %2Fabsolute.md#policy",
				policy,
				section("[Trust](%2Fabsolute.md#policy)\n", {}, { code: "invalid", message: "outside the repository" }),
			],
			[
				"invalid destination: %2Fabsolute.md",
				policy,
				section("[Trust](%2Fabsolute.md)\n", {}, { code: "invalid", message: "outside the repository" }),
			],
			[
				"invalid destination: design/%2E%2E/%2E%2E/%2E%2E/outside.md",
				policy,
				section(
					"[Trust](design/%2E%2E/%2E%2E/%2E%2E/outside.md)\n",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid destination: %2F%2Fexample.com/trust.md#policy",
				policy,
				section(
					"[Trust](%2F%2Fexample.com/trust.md#policy)\n",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid destination: %2E%2E/%2E%2E/outside.md#policy",
				policy,
				section(
					"[Trust](%2E%2E/%2E%2E/outside.md#policy)\n",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"single-quoted title",
				section(
					"# Design\r\n[Trust](design/trust.md 'Writer policy')\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust.md 'Writer policy')\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"parenthesised title",
				section(
					"# Design\r\n[Trust](design/trust.md (Writer policy))\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust.md (Writer policy))\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"normalised split path",
				section(
					"# Design\r\n[Trust](design/nested/../trust.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/nested/../trust.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"colon directory",
				section(
					"# Design\r\n[Trust](design/writer:trust/policy.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer:trust/policy.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer:trust/policy.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer:trust/policy.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer:trust/policy.md is absent" },
				),
			],
			[
				"entity newline",
				section(
					"# Design\r\n[Trust](<design/writer&#10;trust.md>)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer\ntrust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer\\u000atrust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](<design/writer&#10;trust.md>)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer\ntrust.md is absent" },
				),
			],
			[
				"UTF-8 path",
				section(
					"# Design\r\n[Trust](design/caf%C3%A9.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/café.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/café.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/caf%C3%A9.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/café.md is absent" },
				),
			],
			[
				"ignored syntax: image",
				policy,
				section("# Design\n\n![Trust](design/missing.md#trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: indented link",
				policy,
				section("# Design\n\n    [Trust](design/missing.md)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: escaped link",
				policy,
				section("# Design\n\n\\[Trust](design/missing.md)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: non-Markdown split",
				policy,
				section("# Design\n\n[Trust](design/missing.txt)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: uppercase extension",
				policy,
				section("# Design\n\n[Trust](design/missing.MD#trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: scheme in first segment",
				policy,
				section("# Design\n\n[Trust](writer:trust.md#trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: other synthetic host",
				policy,
				section("# Design\n\n[Trust](//other-repository/path.md#trust)\n", {}, "docs/design.md:1 — Design"),
			],
		],
	},
	{
		name: "fragment forms",
		cases: [
			[
				"path with fragment",
				section(
					"# Design\r\n[Trust](design/trust.md#writer-trust)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust.md#writer-trust)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"query and fragment",
				section(
					"# Design\r\n[Trust](design/trust.md?view=1#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust.md?view=1#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"query",
				section(
					"# Design\r\n[Trust](design/trust.md?view=1)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust.md?view=1)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"empty fragment",
				section(
					"# Design\r\n[Trust](architecture.md#)\n\n[unused]: missing.md#ignored\n",
					{ "docs/architecture.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/architecture.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](architecture.md#)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/architecture.md is absent" },
				),
			],
			[
				"multiple fragments",
				section(
					"# Design\r\n[Trust](architecture.md#trust#other)\n\n[unused]: missing.md#ignored\n",
					{ "docs/architecture.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/architecture.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](architecture.md#trust#other)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/architecture.md is absent" },
				),
			],
			[
				"ignored syntax: empty fragment-only",
				policy,
				section("# Design\n\n[Trust](#)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: query self link",
				policy,
				section("# Design\n\n[Trust](?view=1#trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: non-split query without fragment",
				policy,
				section("# Design\n\n[Trust](missing.md?view=1)\n", {}, "docs/design.md:1 — Design"),
			],
		],
	},
	{
		name: "reference styles",
		cases: [
			[
				"reference",
				section(
					"# Design\r\n[Trust][policy]\n\n[policy]: design/trust.md#writer-trust\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust][policy]\n\n[policy]: design/trust.md#writer-trust\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"collapsed reference",
				section(
					"# Design\r\n[Trust][]\n\n[Trust]: design/trust.md#writer-trust 'Writer policy'\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust][]\n\n[Trust]: design/trust.md#writer-trust 'Writer policy'\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"shortcut reference",
				section(
					"# Design\r\n[Trust]\n\n[Trust]: <design/trust.md#writer-trust> (Writer policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust]\n\n[Trust]: <design/trust.md#writer-trust> (Writer policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"first reference definition",
				section(
					"# Design\r\n[Trust][POLICY]\n\n[policy]: design/trust.md#writer-trust\n[policy]: missing.md#ignored\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust][POLICY]\n\n[policy]: design/trust.md#writer-trust\n[policy]: missing.md#ignored\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"character references",
				section(
					"# Design\r\n[Trust](design/trust&#40;writer&#41;.md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust(writer).md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust(writer).md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust&#40;writer&#41;.md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust(writer).md is absent" },
				),
			],
			[
				"CRLF reference",
				section(
					"# Design\r\n[Trust][policy]\r\n\r\n[policy]: design/trust.md#writer-trust\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust][policy]\r\n\r\n[policy]: design/trust.md#writer-trust\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"reference whitespace",
				section(
					"# Design\r\n[Trust][ Writer   policy ]\n\n[writer policy]: design/trust.md\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust][ Writer   policy ]\n\n[writer policy]: design/trust.md\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"ignored syntax: unused reference",
				policy,
				section("# Design\n\n[unused]: design/missing.md#trust\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: undefined reference",
				policy,
				section("# Design\n\n[Trust][unknown]\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: reference image",
				policy,
				section("# Design\n\n![Trust][policy]\n\n[policy]: design/missing.md\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"reference image heading uses alt text",
				heading("## ![Writer trust][policy]\n\n[policy]: policy.png", "docs/design.md:1 — Writer trust"),
				heading("    ## ![Writer trust][policy]\n    \n    [policy]: policy.png", ""),
			],
		],
	},
	{
		name: "heading forms",
		cases: [
			[
				"Setext",
				heading(
					"Design\n======\n\nWriter trust\n------------\nOnly signed writers are trusted.\n",
					"docs/design.md:1 — Design\ndocs/design.md:4 — Writer trust",
				),
				heading(
					"    Design\n    ======\n    \n    Writer trust\n    ------------\n    Only signed writers are trusted.",
					"",
				),
			],
			[
				"indented ATX",
				heading(
					" # Design\n  ## Writer trust\n   ### Signed markers\n",
					"docs/design.md:1 — Design\ndocs/design.md:2 — Writer trust\ndocs/design.md:3 — Signed markers",
				),
				heading("     # Design\n      ## Writer trust\n       ### Signed markers", ""),
			],
			[
				"formatted ATX",
				heading(
					"## Writer *trust* and `signed` [markers](policy.md) ##\n",
					"docs/design.md:1 — Writer trust and signed markers",
				),
				heading("    ## Writer *trust* and `signed` [markers](policy.md) ##", ""),
			],
			[
				"CRLF Setext",
				heading(
					"Design\r\n======\r\n\r\nWriter trust\r\n------------\r\n",
					"docs/design.md:1 — Design\ndocs/design.md:4 — Writer trust",
				),
				heading("    Design\n    ======\n    \n    Writer trust\n    ------------", ""),
			],
			[
				"nested heading",
				heading("> ## Writer trust\n", "docs/design.md:1 — Writer trust"),
				heading("    > ## Writer trust", ""),
			],
			["empty heading", heading("#\n", "docs/design.md:1 — "), heading("    #", "")],
			["ATX level 1: heading", heading("# Policy", "docs/design.md:1 — Policy"), heading("    # Policy", "")],
			["ATX level 1: missing space", policy, heading("#Policy", "")],
			["ATX level 2: heading", policy, heading("    ## Policy", "")],
			["ATX level 2: missing space", policy, heading("##Policy", "")],
			["ATX level 3: heading", heading("### Policy", "docs/design.md:1 — Policy"), heading("    ### Policy", "")],
			["ATX level 3: missing space", policy, heading("###Policy", "")],
			["ATX level 4: heading", heading("#### Policy", "docs/design.md:1 — Policy"), heading("    #### Policy", "")],
			["ATX level 4: missing space", policy, heading("####Policy", "")],
			[
				"ATX level 5: heading",
				heading("##### Policy", "docs/design.md:1 — Policy"),
				heading("    ##### Policy", ""),
			],
			["ATX level 5: missing space", policy, heading("#####Policy", "")],
			[
				"ATX level 6: heading",
				heading("###### Policy", "docs/design.md:1 — Policy"),
				heading("    ###### Policy", ""),
			],
			["ATX level 6: missing space", policy, heading("######Policy", "")],
			["ATX indentation 0: heading", policy, heading("    ## Policy", "")],
			["ATX indentation 0: escaped hash", policy, heading("\\## Policy", "")],
			[
				"ATX indentation 1: heading",
				heading(" ## Policy", "docs/design.md:1 — Policy"),
				heading("     ## Policy", ""),
			],
			["ATX indentation 1: escaped hash", policy, heading(" \\## Policy", "")],
			[
				"ATX indentation 2: heading",
				heading("  ## Policy", "docs/design.md:1 — Policy"),
				heading("      ## Policy", ""),
			],
			["ATX indentation 2: escaped hash", policy, heading("  \\## Policy", "")],
			[
				"ATX indentation 3: heading",
				heading("   ## Policy", "docs/design.md:1 — Policy"),
				heading("       ## Policy", ""),
			],
			["ATX indentation 3: escaped hash", policy, heading("   \\## Policy", "")],
			[
				"Setext equals: heading",
				heading("Policy\n===", "docs/design.md:1 — Policy"),
				heading("    Policy\n    ===", ""),
			],
			[
				"Setext hyphens: heading",
				heading("Policy\n---", "docs/design.md:1 — Policy"),
				heading("    Policy\n    ---", ""),
			],
			["seven hashes", policy, heading("####### Policy", "")],
			["four-space ATX", policy, heading("    ## Policy", "")],
			[
				"strong and emphasis",
				heading("## **Writer** *trust*", "docs/design.md:1 — Writer trust"),
				heading("    ## **Writer** *trust*", ""),
			],
			[
				"entity and escape",
				heading("## Writer &amp; \\*trust\\*", "docs/design.md:1 — Writer & *trust*"),
				heading("    ## Writer &amp; \\*trust\\*", ""),
			],
			[
				"unclosed emphasis",
				heading("## Writer *trust", "docs/design.md:1 — Writer *trust"),
				heading("    ## Writer *trust", ""),
			],
			[
				"closing hashes with space",
				heading("## Policy ##", "docs/design.md:1 — Policy"),
				heading("    ## Policy ##", ""),
			],
			[
				"closing hashes without space",
				heading("## Policy##", "docs/design.md:1 — Policy##"),
				heading("    ## Policy##", ""),
			],
			[
				"CR headings share an LF reader line",
				heading("# Design\r## Policy\r", "docs/design.md:1 — Design\ndocs/design.md:1 — Policy"),
				heading("    # Design\n    ## Policy", ""),
			],
			[
				"mixed endings use LF reader lines",
				heading(
					"# Design\r## Policy\r\n### Trust\nSection\r\n---\r## Last\r",
					"docs/design.md:1 — Design\ndocs/design.md:1 — Policy\ndocs/design.md:2 — Trust\ndocs/design.md:3 — Section\ndocs/design.md:4 — Last",
				),
				heading("```md\n# Design\r## Policy\r\n### Trust\nSection\r\n---\r## Last\r\n```", ""),
			],
			[
				"inline HTML source",
				heading("## Writer <em>trust</em>", "docs/design.md:1 — Writer trust"),
				heading("    ## Writer <em>trust</em>", ""),
			],
			["prose", policy, heading("Writer trust", "")],
			["empty file", policy, heading("", "")],
			[
				"visible path and heading controls",
				{
					kind: "headings",
					files: [
						{
							path: "docs/design/a\nforged.md",
							content: `# Writer\ttrust\u001b[31m${String.fromCharCode(0x202e)}`,
						},
					],
					expected: "docs/design/a\\u000aforged.md:1 — Writer\\u0009trust\\u001b[31m\\u202e",
				},
				{
					kind: "headings",
					files: [
						{
							path: "docs/design/a\nforged.md",
							content: `    # Writer\ttrust\u001b[31m${String.fromCharCode(0x202e)}`,
						},
					],
					expected: "",
				},
			],
			[
				"plain path and heading",
				{
					kind: "headings",
					files: [{ path: "docs/design/plain.md", content: "# Writer trust" }],
					expected: "docs/design/plain.md:1 — Writer trust",
				},
				{
					kind: "headings",
					files: [{ path: "docs/design/plain.md", content: "    # Writer trust" }],
					expected: "",
				},
			],
			[
				"image heading uses alt text",
				heading("## ![Writer trust](policy.png)", "docs/design.md:1 — Writer trust"),
				heading("    ## ![Writer trust](policy.png)", ""),
			],
			["prose image creates no heading", policy, heading("![Writer trust](policy.png)", "")],
			[
				"empty image alt creates no text",
				heading("## ![](policy.png)", "docs/design.md:1 — "),
				heading("    ## ![](policy.png)", ""),
			],
		],
	},
	{
		name: "fences and inline code",
		cases: [
			[
				"encoded space",
				section(
					"# Design\r\n[Trust](design/writer%20trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer%20trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer trust.md is absent" },
				),
			],
			[
				"encoded delimiter",
				section(
					"# Design\r\n[Trust](design/writer%23trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer#trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer#trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer%23trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer#trust.md is absent" },
				),
			],
			[
				"percent-encoded scheme",
				section(
					"# Design\r\n[Trust](https%3A//host/trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/https:/host/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/https:/host/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](https%3A//host/trust.md#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/https:/host/trust.md is absent" },
				),
			],
			[
				"encoded extension",
				section(
					"# Design\r\n[Trust](design/trust%2Emd#policy)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/trust%2Emd#policy)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"encoded colon directory",
				section(
					"# Design\r\n[Trust](design/writer%3Atrust/policy.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer:trust/policy.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer:trust/policy.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer%3Atrust/policy.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer:trust/policy.md is absent" },
				),
			],
			[
				"encoded query delimiter",
				section(
					"# Design\r\n[Trust](design/writer%3Ftrust.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer?trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer?trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer%3Ftrust.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer?trust.md is absent" },
				),
			],
			[
				"encoded slash",
				section(
					"# Design\r\n[Trust](design%2Ftrust.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/trust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design%2Ftrust.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/trust.md is absent" },
				),
			],
			[
				"encoded newline",
				section(
					"# Design\r\n[Trust](design/writer%0Atrust.md)\n\n[unused]: missing.md#ignored\n",
					{ "docs/design/writer\ntrust.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/design/writer\\u000atrust.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](design/writer%0Atrust.md)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/design/writer\ntrust.md is absent" },
				),
			],
			[
				"ignored syntax: inline code",
				policy,
				section("# Design\n\n`[Trust](design/missing.md#trust)`\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: nested code span",
				policy,
				section("# Design\n\n``a ` [Trust](design/missing.md)``\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: multiline code span",
				policy,
				section("# Design\n\n`Example\n[Trust](design/missing.md)`\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: HTML block",
				policy,
				section("# Design\n\n<div>\n[Trust](design/missing.md)\n</div>\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"ignored syntax: external encoded scheme path",
				policy,
				section("# Design\n\n[Trust](https://host/writer%3Atrust.md#trust)\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"unclosed code span",
				section(
					"# Design\r\n`unclosed [Trust](architecture.md#trust)\n\n[unused]: missing.md#ignored\n",
					{ "docs/architecture.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/architecture.md:1 — Writer trust",
				),
				section(
					"# Design\r\n`unclosed [Trust](architecture.md#trust)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/architecture.md is absent" },
				),
			],
			[
				"invalid backtick info",
				section(
					"# Design\r\n```md` [Trust](architecture.md#trust)\n\n[unused]: missing.md#ignored\n",
					{ "docs/architecture.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\ndocs/architecture.md:1 — Writer trust",
				),
				section(
					"# Design\r\n```md` [Trust](architecture.md#trust)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section docs/architecture.md is absent" },
				),
			],
			[
				"``` equal close",
				heading("```md\n## Inside\n```\n## Outside", "docs/design.md:4 — Outside"),
				heading("    ```md\n    ## Inside\n    ```\n    ## Outside", ""),
			],
			[
				"``` link equal close",
				policy,
				section("# Design\n```md\n[Example](missing.md#trust)\n```\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"``` longer close",
				heading("```md\n## Inside\n   ```` \t\n## Outside", "docs/design.md:4 — Outside"),
				heading("    ```md\n    ## Inside\n       ```` \t\n    ## Outside", ""),
			],
			[
				"``` link longer close",
				policy,
				section("# Design\n```md\n[Example](missing.md#trust)\n   ```` \t\n", {}, "docs/design.md:1 — Design"),
			],
			["``` short close", policy, heading("```md\n## Inside\n``\n## Outside", "")],
			[
				"``` link short close",
				policy,
				section("# Design\n```md\n[Example](missing.md#trust)\n``\n", {}, "docs/design.md:1 — Design"),
			],
			["``` different marker", policy, heading("```md\n## Inside\n~~~\n## Outside", "")],
			[
				"``` link different marker",
				policy,
				section("# Design\n```md\n[Example](missing.md#trust)\n~~~\n", {}, "docs/design.md:1 — Design"),
			],
			["``` trailing text", policy, heading("```md\n## Inside\n```ts\n## Outside", "")],
			[
				"``` link trailing text",
				policy,
				section("# Design\n```md\n[Example](missing.md#trust)\n```ts\n", {}, "docs/design.md:1 — Design"),
			],
			["``` unclosed", policy, heading("```md\n## Inside\n\n## Outside", "")],
			[
				"``` link unclosed",
				policy,
				section("# Design\n```md\n[Example](missing.md#trust)\n\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"``` closing whitespace",
				heading("```md\n## Inside\n``` \t\n## Outside", "docs/design.md:4 — Outside"),
				heading("    ```md\n    ## Inside\n    ``` \t\n    ## Outside", ""),
			],
			[
				"``` CRLF example",
				section(
					"# Design\r\n```md\r\n[Example](missing.md#trust)\r\n## Inside\r\n```\r\n## Outside\r\n",
					{},
					"docs/design.md:1 — Design\ndocs/design.md:6 — Outside",
				),
				{
					kind: "revision",
					files: {
						"docs/design.md":
							"# Design\r\n```md\r\n[Example](missing.md#trust)\r\n## Inside\r\n```\r\n## Outside\r\n",
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"~~~ equal close",
				heading("~~~md\n## Inside\n~~~\n## Outside", "docs/design.md:4 — Outside"),
				heading("    ~~~md\n    ## Inside\n    ~~~\n    ## Outside", ""),
			],
			[
				"~~~ link equal close",
				policy,
				section("# Design\n~~~md\n[Example](missing.md#trust)\n~~~\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"~~~ longer close",
				heading("~~~md\n## Inside\n   ~~~~ \t\n## Outside", "docs/design.md:4 — Outside"),
				heading("    ~~~md\n    ## Inside\n       ~~~~ \t\n    ## Outside", ""),
			],
			[
				"~~~ link longer close",
				policy,
				section("# Design\n~~~md\n[Example](missing.md#trust)\n   ~~~~ \t\n", {}, "docs/design.md:1 — Design"),
			],
			["~~~ short close", policy, heading("~~~md\n## Inside\n~~\n## Outside", "")],
			[
				"~~~ link short close",
				policy,
				section("# Design\n~~~md\n[Example](missing.md#trust)\n~~\n", {}, "docs/design.md:1 — Design"),
			],
			["~~~ different marker", policy, heading("~~~md\n## Inside\n```\n## Outside", "")],
			[
				"~~~ link different marker",
				policy,
				section("# Design\n~~~md\n[Example](missing.md#trust)\n```\n", {}, "docs/design.md:1 — Design"),
			],
			["~~~ trailing text", policy, heading("~~~md\n## Inside\n~~~ts\n## Outside", "")],
			[
				"~~~ link trailing text",
				policy,
				section("# Design\n~~~md\n[Example](missing.md#trust)\n~~~ts\n", {}, "docs/design.md:1 — Design"),
			],
			["~~~ unclosed", policy, heading("~~~md\n## Inside\n\n## Outside", "")],
			[
				"~~~ link unclosed",
				policy,
				section("# Design\n~~~md\n[Example](missing.md#trust)\n\n", {}, "docs/design.md:1 — Design"),
			],
			[
				"~~~ closing whitespace",
				heading("~~~md\n## Inside\n~~~ \t\n## Outside", "docs/design.md:4 — Outside"),
				heading("    ~~~md\n    ## Inside\n    ~~~ \t\n    ## Outside", ""),
			],
			[
				"~~~ CRLF example",
				section(
					"# Design\r\n~~~md\r\n[Example](missing.md#trust)\r\n## Inside\r\n~~~\r\n## Outside\r\n",
					{},
					"docs/design.md:1 — Design\ndocs/design.md:6 — Outside",
				),
				{
					kind: "revision",
					files: {
						"docs/design.md":
							"# Design\r\n~~~md\r\n[Example](missing.md#trust)\r\n## Inside\r\n~~~\r\n## Outside\r\n",
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"invalid backtick info string",
				heading(
					"```md`\n## Real policy\n~~~md`\n## Example\n~~~\n## Outside",
					"docs/design.md:2 — Real policy\ndocs/design.md:6 — Outside",
				),
				heading("    ```md`\n    ## Real policy\n    ~~~md`\n    ## Example\n    ~~~\n    ## Outside", ""),
			],
			["prose and indented code", policy, heading("ordinary prose\n\n    ## Example\n\n\\# Escaped\n", "")],
			[
				"fenced Setext example",
				heading(
					"```md\nWriter trust\n------------\n```\n\nReal policy\n-----------\n",
					"docs/design.md:6 — Real policy",
				),
				heading(
					"    ```md\n    Writer trust\n    ------------\n    ```\n    \n    Real policy\n    -----------",
					"",
				),
			],
			["Setext equals: code", policy, heading("    Policy\n    ===", "")],
			["Setext hyphens: code", policy, heading("    Policy\n    ---", "")],
			[
				"CRLF fenced headings",
				heading(
					"# Design\r\n## Writer trust\r\n```md\r\n## Example\r\n``` \t\r\n## Real policy\r\n",
					"docs/design.md:1 — Design\ndocs/design.md:2 — Writer trust\ndocs/design.md:6 — Real policy",
				),
				heading("    # Design\n    ## Writer trust\n    ```md\n    ## Example\n    ``` \t\n    ## Real policy", ""),
			],
			["HTML block headings", policy, heading("<div>\n## Example\n</div>", "")],
		],
	},
	{
		name: "front matter",
		cases: [
			[
				"YAML",
				section(
					"---\ntitle: metadata\n---\n# Policy\n[Trust](design/trust.md)",
					{ "docs/design/trust.md": "# Trust" },
					"docs/design.md:4 — Policy\ndocs/design/trust.md:1 — Trust",
				),
				section(
					"---\n# Fake\n[Trust](design/missing.md)\nSupersedes: old.md\n---\n# Policy",
					{},
					"docs/design.md:6 — Policy",
				),
			],
			[
				"TOML",
				section(
					"+++\ntitle: metadata\n+++\n# Policy\n[Trust](design/trust.md)",
					{ "docs/design/trust.md": "# Trust" },
					"docs/design.md:4 — Policy\ndocs/design/trust.md:1 — Trust",
				),
				section(
					"+++\n# Fake\n[Trust](design/missing.md)\nSupersedes: old.md\n+++\n# Policy",
					{},
					"docs/design.md:6 — Policy",
				),
			],
		],
	},
	{
		name: "revision and boundary cases",
		cases: [
			[
				"repository boundary",
				section(
					"# Design\r\n[Trust](../policy.md#trust)\n\n[unused]: missing.md#ignored\n",
					{ "policy.md": "## Writer trust\r\n" },
					"docs/design.md:1 — Design\npolicy.md:1 — Writer trust",
				),
				section(
					"# Design\r\n[Trust](../policy.md#trust)\n\n[unused]: missing.md#ignored\n",
					{},
					{ code: "incomplete", message: "The base design section policy.md is absent" },
				),
			],
			[
				"invalid boundary: ../../outside.md#trust",
				policy,
				section(
					"# Design\n[Trust](../../outside.md#trust)",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: /absolute.md#trust",
				policy,
				section(
					"# Design\n[Trust](/absolute.md#trust)",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: %2fabsolute.md#trust",
				policy,
				section(
					"# Design\n[Trust](%2fabsolute.md#trust)",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: /repository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](/repository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: /%72epository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](/%72epository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: %2Frepository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](%2Frepository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: %2frepository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](%2frepository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: \\repository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](\\repository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: %5Crepository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](%5Crepository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: %5crepository/docs/design/trust.md#x",
				policy,
				section(
					"# Design\n[Trust](%5crepository/docs/design/trust.md#x)",
					{ "docs/design/trust.md": "## Trust" },
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"invalid boundary: ../%2E%2E/outside.md#trust",
				policy,
				section(
					"# Design\n[Trust](../%2E%2E/outside.md#trust)",
					{},
					{ code: "invalid", message: "outside the repository" },
				),
			],
			[
				"duplicate links sorted once",
				section(
					"# Design\n[Z](design/z.md)\n[A](architecture.md#one)\n[A again](architecture.md#two)\n",
					{ "docs/design/z.md": "# Z", "docs/architecture.md": "# A\n## Other" },
					"docs/design.md:1 — Design\ndocs/architecture.md:1 — A\ndocs/architecture.md:2 — Other\ndocs/design/z.md:1 — Z",
				),
				{
					kind: "revision",
					files: {
						"docs/design.md":
							"# Design\n[Z](design/z.md)\n[A](architecture.md#one)\n[A again](architecture.md#two)\n",
						"docs/design/z.md": "# Z",
						"docs/architecture.md": "# A\n## Other",
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"self fragments use all own headings",
				section(
					"# Design\n## Policy\n[Self](#policy)\n[Self file](./design.md#policy)\n",
					{},
					"docs/design.md:1 — Design\ndocs/design.md:2 — Policy",
				),
				{
					kind: "revision",
					files: { "docs/design.md": "# Design\n## Policy\n[Self](#policy)\n[Self file](./design.md#policy)\n" },
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"one-hop discovery",
				section(
					"# Design\n[Trust](design/trust.md)",
					{ "docs/design/trust.md": "# Trust\n[Example](missing.md#trust)" },
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Trust",
				),
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Trust\n[Example](missing.md#trust)",
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"base headings survive head rename",
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Writer trust",
					},
					head: { "docs/design.md": "# Publisher eligibility", "docs/design/trust.md": "# Receipts" },
					expected: "docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				},
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Writer trust",
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"base links survive head deletion",
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Writer trust",
					},
					remove: ["docs/design/trust.md"],
					expected: "docs/design.md:1 — Design\ndocs/design/trust.md:1 — Writer trust",
				},
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Writer trust",
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"base ignores uncommitted design",
				policy,
				{
					kind: "revision",
					files: { "docs/design.md": "# Design" },
					worktree: { "docs/design.md": "# Changed\n[Missing](design/missing.md)" },
					expected: "docs/design.md:1 — Design",
				},
			],
			[
				"absent base design ignores head addition",
				policy,
				{
					kind: "revision",
					files: { "src/index.ts": "export const value = 1;" },
					head: { "docs/design.md": "# Head" },
					expected: "",
				},
			],
			[
				"invalid revision refuses read",
				policy,
				{
					kind: "revision",
					files: { "docs/design.md": "# Design" },
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"docs/design.md: symlink refused",
				policy,
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Trust",
						"docs/target.md": "# Target",
					},
					symlink: { path: "docs/design.md", target: "target.md" },
					error: { code: "symlink" },
				},
			],
			[
				"docs/design.md: read 327680 bytes",
				section(
					`# Bound\n${"x".repeat(327672)}`,
					{ "docs/design/trust.md": "# Trust" },
					"docs/design.md:1 — Bound",
				),
				{
					kind: "revision",
					files: { "docs/design.md": `# Bound\n${"x".repeat(327672)}`, "docs/design/trust.md": "# Trust" },
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"docs/design.md: 300000 bytes",
				section(`# Bound\n${"x".repeat(299992)}`, {}, "docs/design.md:1 — Bound"),
				policy,
			],
			[
				"docs/design.md: read 327681 bytes",
				policy,
				section(`# Bound\n${"x".repeat(327673)}`, { "docs/design/trust.md": "# Trust" }, { code: "tooLarge" }),
			],
			[
				"docs/design/trust.md: symlink refused",
				policy,
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": "# Trust",
						"docs/target.md": "# Target",
					},
					symlink: { path: "docs/design/trust.md", target: "../target.md" },
					error: { code: "symlink" },
				},
			],
			[
				"docs/design/trust.md: read 327680 bytes",
				section(
					"# Design\n[Trust](design/trust.md)",
					{
						"docs/design/trust.md": `# Bound\n${"x".repeat(327672)}`,
					},
					"docs/design.md:1 — Design\ndocs/design/trust.md:1 — Bound",
				),
				{
					kind: "revision",
					files: {
						"docs/design.md": "# Design\n[Trust](design/trust.md)",
						"docs/design/trust.md": `# Bound\n${"x".repeat(327672)}`,
					},
					revision: "missing-revision",
					error: { code: "unknownCommit" },
				},
			],
			[
				"docs/design/trust.md: read 327681 bytes",
				policy,
				section(
					"# Design\n[Trust](design/trust.md)",
					{
						"docs/design/trust.md": `# Bound\n${"x".repeat(327673)}`,
					},
					{ code: "tooLarge" },
				),
			],
			[
				"index exactly 65536 bytes",
				heading(`# ${"x".repeat(65515)}`, `docs/design.md:1 — ${"x".repeat(65515)}`),
				heading(`    # ${"x".repeat(65515)}`, ""),
			],
			[
				"index one byte past",
				policy,
				{
					kind: "headings",
					files: [{ path: "docs/design.md", content: `# ${"x".repeat(65516)}` }],
					error: { code: "incomplete", message: "1 headings omitted; review refused" },
				},
			],
			[
				"index multibyte exactly at bound",
				heading(`# ${"x".repeat(65513)}é`, `docs/design.md:1 — ${"x".repeat(65513)}é`),
				heading(`    # ${"x".repeat(65513)}é`, ""),
			],
			[
				"index multibyte one byte past",
				policy,
				{
					kind: "headings",
					files: [{ path: "docs/design.md", content: `# ${"x".repeat(65514)}é` }],
					error: { code: "incomplete", message: "1 headings omitted; review refused" },
				},
			],
			[
				"index two omitted headings",
				policy,
				{
					kind: "headings",
					files: [{ path: "docs/design.md", content: `# ${"x".repeat(65515)}\n## Another` }],
					error: { code: "incomplete", message: "2 headings omitted; review refused" },
				},
			],
			[
				"heading-dense file at the line bound stops at the index bound",
				policy,
				{
					kind: "headings",
					files: [{ path: "docs/design.md", content: "# a\n".repeat(20000) }],
					error: { code: "incomplete", message: `${rowsPastIndexBound()} headings omitted; review refused` },
				},
			],
			["aggregate: exactly 1048576 bytes across design.md and four linked files", aggregate(0), aggregate(1)],
			...[
				["LF", "\n", true],
				["CRLF", "\r\n", true],
				["CR", "\r", true],
				["no final newline", "\n", false],
			].map(
				([name, ending, final]): Pair => [
					`lines: 20000 with ${name}`,
					lines(20000, ending as string, final as boolean),
					lines(20001, ending as string, final as boolean),
				],
			),
			[
				"lines: a linked file counts too",
				section(
					"# D\n[a](design/a.md)",
					{ "docs/design/a.md": "# A\n" + "x\n".repeat(19999) },
					"docs/design.md:1 — D\ndocs/design/a.md:1 — A",
				),
				section(
					"# D\n[a](design/a.md)",
					{ "docs/design/a.md": "# A\n" + "x\n".repeat(20000) },
					{ code: "incomplete", message: "Design file docs/design/a.md has 20001 lines" },
				),
			],
			["linked files: 64", linked(64), linked(65)],
			["empty index", policy, heading("", "")],
			["no files", policy, { kind: "headings", files: [], expected: "" }],
		],
	},
];

function heading(content: string, expected: string): SectionCase {
	return { kind: "headings", files: [{ path: "docs/design.md", content }], expected };
}
function rowsPastIndexBound(): number {
	let bytes = 0;
	for (let line = 1; ; line++) {
		bytes += Buffer.byteLength(`docs/design.md:${line} — a`, "utf8") + (line === 1 ? 0 : 1);
		if (bytes > designIndexLimits.bytes) return line;
	}
}

function aggregate(extra: number): SectionCase {
	const design = "# D\n[a](design/a.md) [b](design/b.md) [c](design/c.md) [d](design/d.md)\n";
	const full = (heading: string) => `# ${heading}\n${"x".repeat(327680 - 4)}`;
	const last = `# E\n${"x".repeat(1048576 - 3 * 327680 - Buffer.byteLength(design, "utf8") - 4 + extra)}`;
	const files = {
		"docs/design/a.md": full("A"),
		"docs/design/b.md": full("B"),
		"docs/design/c.md": full("C"),
		"docs/design/d.md": last,
	};
	return section(
		design,
		files,
		extra === 0
			? "docs/design.md:1 — D\ndocs/design/a.md:1 — A\ndocs/design/b.md:1 — B\ndocs/design/c.md:1 — C\ndocs/design/d.md:1 — E"
			: { code: "incomplete", message: "Design files total 1048577 bytes by docs/design/d.md" },
	);
}

function lines(count: number, ending: string, final: boolean): SectionCase {
	const body = ["# D", ...Array.from({ length: count - 1 }, () => "x")].join(ending) + (final ? ending : "");
	return section(
		body,
		{},
		count > 20000
			? { code: "incomplete", message: `Design file docs/design.md has ${count} lines; the limit is 20000` }
			: "docs/design.md:1 — D",
	);
}

function linked(count: number): SectionCase {
	const names = Array.from({ length: count }, (_, i) => `f${String(i).padStart(2, "0")}`);
	return section(
		`# D\n${names.map((name) => `[${name}](design/${name}.md)`).join(" ")}\n`,
		Object.fromEntries(names.map((name) => [`docs/design/${name}.md`, ""])),
		count > 64
			? { code: "incomplete", message: `Design links ${count} section files; the limit is 64` }
			: "docs/design.md:1 — D",
	);
}

function section(
	content: string,
	files: Record<string, string>,
	result: string | { code: string; message?: string },
): SectionCase {
	return {
		kind: "revision",
		files: { "docs/design.md": content, ...files },
		...(typeof result === "string" ? { expected: result } : { error: result }),
	};
}

describe.each(tables.map((table) => [table.name, table.cases] as const))(
	"%s",
	{ timeout: 60_000 },
	(_concern, cases) => {
		it.each(cases)("%s", async (_name, positive, negative) => {
			await checkCase(positive);
			await checkCase(negative);
		});
	},
);

describe("line cap runs before parsing", () => {
	const lineFile = (path: string, count: number) => ({ path, content: `# D\n${"x\n".repeat(count - 1)}` });
	const parses = (files: { path: string; content: string }[]) => {
		const parse = vi.spyOn(MarkdownDocument, "parse");
		try {
			DesignSections.from(files);
		} catch {
			// the refusal is asserted by the line-bound table
		}
		const calls = parse.mock.calls.length;
		parse.mockRestore();
		return calls;
	};

	it("does not parse an oversized docs/design.md", () => {
		expect(parses([lineFile("docs/design.md", 20001)])).toBe(0);
	});

	it("does not parse an oversized linked file", () => {
		expect(parses([lineFile("docs/design.md", 2), lineFile("docs/design/a.md", 20001)])).toBe(1);
	});

	it("refuses 65 links before reading any linked file", async () => {
		const names = Array.from({ length: 65 }, (_, i) => `f${String(i).padStart(2, "0")}`);
		const design = `# D\n${names.map((name) => `[${name}](design/${name}.md)`).join(" ")}\n`;
		await checkCase(
			section(design, {}, { code: "incomplete", message: "Design links 65 section files; the limit is 64" }),
		);
	});

	it("refuses the file that passes the total before parsing it", async () => {
		const parse = vi.spyOn(MarkdownDocument, "parse");
		try {
			await checkCase(aggregate(1));
			expect(parse).toHaveBeenCalledTimes(4);
		} finally {
			parse.mockRestore();
		}
	});

	it("parses a file at the line bound", () => {
		expect(parses([lineFile("docs/design.md", 20000)])).toBe(1);
	});
});

async function checkCase(row: SectionCase): Promise<void> {
	expect(designIndexLimits).toEqual({ bytes: 65536 });
	expect(designFileLimits).toEqual({ bytes: 327680, totalBytes: 1048576, lines: 20000, linkedFiles: 64 });
	if (row.kind === "headings") {
		if (row.error)
			expect(() => DesignSections.from(row.files)).toThrow(
				expect.objectContaining({
					code: row.error.code,
					message: expect.stringContaining(row.error.message ?? ""),
				}),
			);
		else expect(DesignSections.from(row.files).render()).toBe(row.expected);
		return;
	}
	const repo = temporaryDirectory();
	try {
		gitIn(repo, "init", "--quiet", "--initial-branch=main");
		writeFiles(repo, row.files);
		if (row.symlink) {
			rmSync(join(repo, row.symlink.path));
			symlinkSync(row.symlink.target, join(repo, row.symlink.path));
		}
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "-m", "base");
		const base = gitIn(repo, "rev-parse", "HEAD");
		if (row.head || row.remove) {
			writeFiles(repo, row.head ?? {});
			for (const path of row.remove ?? []) gitIn(repo, "rm", "--quiet", "--", path);
			gitIn(repo, "add", "--all");
			gitIn(repo, "commit", "--quiet", "-m", "head");
		}
		writeFiles(repo, row.worktree ?? {});
		const index = DesignSections.load(repo, row.revision ?? base);
		if (row.error) {
			await expect(index).rejects.toMatchObject({
				code: row.error.code,
				...(row.error.message ? { message: expect.stringContaining(row.error.message) } : {}),
			});
		} else expect((await index).render()).toBe(row.expected);
	} finally {
		removeDirectory(repo);
	}
}

it("names each file it reads at a commit, and docs/design.md where that commit has none", async () => {
	const repo = temporaryDirectory();
	const made = (files: Record<string, string>) => {
		writeFiles(repo, files);
		gitIn(repo, "add", "--all");
		gitIn(repo, "commit", "--quiet", "--message=commit");
		return gitIn(repo, "rev-parse", "HEAD");
	};
	try {
		gitIn(repo, "init", "--quiet");
		expect(await DesignSections.files(repo, made({ "a.md": "a\n" }))).toEqual(["docs/design.md"]);
		const design = "# D\n[b](design/b.md) [a](design/a.md) [notes](notes.md) [part](notes.md#part) [code](a.ts)\n";
		expect(await DesignSections.files(repo, made({ "docs/design.md": design }))).toEqual([
			"docs/design.md",
			"docs/design/a.md",
			"docs/design/b.md",
			"docs/notes.md",
		]);
		rmSync(join(repo, "docs/design.md"));
		symlinkSync("notes.md", join(repo, "docs/design.md"));
		expect(await DesignSections.files(repo, made({}))).toEqual(["docs/design.md"]);
		rmSync(join(repo, "docs/design.md"));
		const broken = made({ "docs/design.md": "# Lost\n" });
		const blob = gitIn(repo, "rev-parse", `${broken}:docs/design.md`);
		rmSync(join(repo, ".git/objects", blob.slice(0, 2), blob.slice(2)));
		await expect(DesignSections.files(repo, broken)).rejects.toMatchObject({
			name: "SourceError",
			code: "unreadable",
		});
	} finally {
		removeDirectory(repo);
	}
});
