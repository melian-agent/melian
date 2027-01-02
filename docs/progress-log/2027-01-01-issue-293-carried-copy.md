# The published package passes an audit

For [issue #293](https://github.com/melian-agent/melian/issues/293), as [the decision](../decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md) sets out.

- **Before,** an empty project that installed our tarballs got zod 3.25.76 and failed `npm audit --audit-level=high`. **After,** it gets zod 4.6.7 alone and passes.
- `npm run pack` puts the copy in, through `scripts/carry-sandbox-runtime.mjs`, and CI's packing step audits the install. That step also checks that the installed CLI runs a real probe, which starts the copy.
- A test runs the audit line of `check.yml` over an install that carries zod 3, and it fails.
- `scripts/carry-sandbox-runtime.mjs` guards trust: it decides which sandbox a user's probes run under. [The inventory](2027-01-01-issue-293-carried-copy-mutants.json) holds its 103 mutants, each killed by a named test run alone at d03b3aff9.

## The first reviews

Three reviews read 23cdd5234. None found a fault in the package as CI packs it. d99213f9d answers what they found in the script:

- **A package missing from `node_modules` was packed as if nothing were wrong.** With the SOCKS server deleted, the copy could not load. The script asked npm what was installed; it now asks what the lockfile gives sandbox-runtime, and looks for each.
- **A failure before packing began left the plain tarball in the release folder.** Every tarball is now packed aside, and the pipeline's reaches that folder only once it holds the copy.
- **The edit could have changed another zod range** in an oddly spaced manifest, unseen. The edited manifest is now parsed and compared with the one wanted.
- **No test held the comparison with npm's record** beyond one field. Two more do now.
- **The decision said that no schema limits a list's length.** One does.

The round of those fixes, at a25be7297, found no fault in what is packed, and three small gaps. 8a57785a2 closes them: an integrity of `null` or an empty string passed as present, a refusal printed a file's name with its control characters, and no test ran `pack.mjs` through a failure.

The round after that, at 4c1c01adc, again found no fault in what is packed. d03b3aff9 answers its five points: a package folder that is a link is refused, the tarball is never written over what is there, `npm run pack` refuses a folder in use, a manifest that is not JSON is named and not quoted, and the tests pack a version other than 0.0.0.
