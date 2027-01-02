# The published package passes an audit

For [issue #293](https://github.com/melian-agent/melian/issues/293), as [the decision](../decisions/2027-01-01-the-published-package-carries-sandbox-runtime.md) sets out.

- **Before,** an empty project that installed our tarballs got zod 3.25.76 and failed `npm audit --audit-level=high`. **After,** it gets zod 4.6.7 alone and passes.
- `npm run pack` puts the copy in, through `scripts/carry-sandbox-runtime.mjs`, and CI's packing step audits the install. That step also checks that the installed CLI runs a real probe, which starts the copy.
- A test runs the audit line of `check.yml` over an install that carries zod 3, and it fails.
- `scripts/carry-sandbox-runtime.mjs` and `scripts/pack.mjs` guard trust: they decide which sandbox a user's probes run under. [The inventory](2027-01-01-issue-293-carried-copy-mutants.json) holds their 66 mutants, each killed by a named test run alone at 334da84e3.

## The first reviews

Three reviews read 23cdd5234. None found a fault in the package as CI packs it. d99213f9d answers what they found in the script:

- **A package missing from `node_modules` was packed as if nothing were wrong.** With the SOCKS server deleted, the copy could not load. The script asked npm what was installed; it now asks what the lockfile gives sandbox-runtime, and looks for each.
- **A failure before packing began left the plain tarball in the release folder.** Every tarball is now packed aside, and the pipeline's reaches that folder only once it holds the copy.
- **The edit could have changed another zod range** in an oddly spaced manifest, unseen. The edited manifest is now parsed and compared with the one wanted.
- **No test held the comparison with npm's record** beyond one field. Two more do now.
- **The decision said that no schema limits a list's length.** One does.

The round of those fixes, at a25be7297, found no fault in what is packed, and three small gaps. 8a57785a2 closes them: an integrity of `null` or an empty string passed as present, a refusal printed a file's name with its control characters, and no test ran `pack.mjs` through a failure.

The round after that, at 4c1c01adc, again found no fault in what is packed. d03b3aff9 answers its five points: a package folder that is a link is refused, the tarball is never written over what is there, `npm run pack` refuses a folder in use, a manifest that is not JSON is named and not quoted, and the tests pack a version other than 0.0.0.

## The copy comes from a fresh install

The fourth round, at 583b39c6c, found a second batch of ways for odd content on the packing machine to get past the script: a linked parent folder, a pipe, an unreadable file, two packs at once. That was one class of defect twice running, so the design changed, as the coordinator agreed [on the pull request](https://github.com/melian-agent/melian/pull/1036#issuecomment-8295431353).

**Before,** the script read the checkout's `node_modules` and checked it by hand. **After,** npm installs from the lockfile into a temporary folder and checks each package's hash, git compares the result with the tarball, and a rename publishes the release whole. The script's own checks of links, versions, hashes and names went, and it fell from 155 lines to 80. The package it makes is the same, byte for byte.

A first proof run of the new script ran `npm ci` in the checkout, through a mutant that dropped its folder. The tests now run in a temporary folder, with an npm cache of their own.

The round of that change, at c1131b0ad, found two faults in the new code and two promises with no test. 3c549ddb8 answers them. The copy dropped any file or folder named `.bin`, where it meant npm's links alone; npm now makes no such links, so nothing is dropped, and sandbox-runtime's `dist/cli.js` keeps the mode it was published with. A stray file beside the packages stopped the pack. And tests now hold that the install runs no package's script, and that it runs under our `.npmrc`.

The round after that, at 89b49868f, found that six of the tests proved nothing. Each changed a copy that lay inside the folder git compares, so git always reported it, whatever the script did. They now change a copy kept apart, and each expects git's exact lines. It also found that git compared the finished package with the folder the script had edited, so a fault in the edit itself went unseen. 1b676eac8 compares it with what npm installed, by an exact list of differences. Git also no longer finds a repository around the temporary folder, whose settings could hide a changed line ending, and the NOTICE names each package without the licence its manifest claims.

The round of that, at 976b1c1b4, again found no fault in the package. 334da84e3 closes its three points: the script took the first zod npm listed, which another package could bring, and now asks npm for the one sandbox-runtime resolves; git's exit status is read as well as what it prints; and a test holds that the system's git settings are not read.

The round after that, at 18d7dcc0b, found two promises of `pack.mjs` with no test, and the maintainer ruled that both be written here. `scripts/pack.test.mjs` holds them, and the script needed no change. One packs real workspaces whose lifecycle scripts would leave a file, and fails when `--ignore-scripts` is taken away or set to false. The other holds one pack once its tarballs are written, and lets a second finish into the same folder: one whole release stands, and nothing of the two is mixed. It fails when both prepare in one fixed folder.
