# Probes run the pinned tools the base policy names

Amends: [Probes run git and import workspace packages](2026-11-22-probes-run-git-and-workspace-imports.md), what a probe may run beside the host's programs
Amends: [A round probes in its own job, behind a containment check](2026-11-16-round-job-probes-behind-containment.md), what the step reads from the base policy and proves

Status: the maintainer ruled on 2026-12-06, in the coordinator's session, [on issue #690](https://github.com/melian-agent/melian/issues/690#issuecomment-7453338633). Asked "May a probe's sandbox read the tools Melian has already fetched and verified, read-only?", he answered "690 tools yes". The condition that only the base's policy decides which tools a probe sees is the coordinator's: it was part of the recommendation he answered, in the coordinator's wording. Built for [issue #725](https://github.com/melian-agent/melian/issues/725).

## Problem

A probe could run only the host's programs, Node and git. A lens that wanted to prove a finding with a tool Melian already pins, such as Enola, found it missing from the probe's `PATH`, so the prober skipped the attack. Melian had already fetched that tool and checked it against a pinned hash.

Granting the probe a read of Melian's tool cache would hand code the change under review can influence a view of the cache's layout, and a cache entry can be swapped between its check and its read. The attacking review of the builder's rule, [on issue #690](https://github.com/melian-agent/melian/issues/690#issuecomment-7454246781), showed a copy built from the cached binary after `digest()` took the swapped bytes.

## Choice

A root `melian.yaml` may name at most 8 pinned tools under `probe.tools`. `node`, `npm`, `npx`, `corepack` and `git` are refused, since a probe already resolves those to the reviewer's own. Nested files and `melian.local.yaml` refuse every `probe` key. A name Melian's manifest does not pin is a configuration error at `probe.tools.<i>`, so a typo fails the review. The probe reads nothing of the cache: it gets a copy.

The seven changes:

1. **The digest is tied to the pin.** `ToolCache.member` materialises the entry, reads its archive once with `O_NOFOLLOW`, hashes those bytes against the pin's SHA-256, and extracts the executable from the same buffer. The review records the executable's SHA-256 from that read, and each probe's copy comes from a fresh read checked against it.
2. **Cleanup works.** The copy is mode 0555 in a 0700 `tools` directory under the scratch, which the probe cannot write and `close()` can remove.
3. **The tools come first on `PATH`,** ahead of Node's directory and the macOS git script, so no program of the same name shadows one.
4. **Failure is closed and named.** A tool that cannot be fetched or checked when the review starts is the gap cause `tool-unavailable`: the level runs without probes, or fails under `--require-probes`. A copy that fails its check in `Probe.open` throws `toolUnverified`; `run_probe` records it and refuses every later probe of that level, which fails under `--require-probes` as `tool-unverified`. The closed set of causes grows from ten to twelve.
5. **Only the base decides.** `probe.tools` is read from the base policy alone, never the head's or the review's own configuration.
6. **The key.** The probing environment holds the tools as sorted `{ name, digest }` entries, and nothing for an empty list, so earlier keys hold.
7. **Order and containment.** `Probe.open` copies the tools after writing the head, linking the install and writing the probe, just before the sandbox opens, so a head whose links leave its tree is refused before any tool is read. The containment step provisions the base's tools as the review does and adds the tools directory to its public roots.

### The four policy paths

Each path reads `probe.tools` from one base:

- A pull request reads its policy revision commit, the base the host names.
- A three-dot range reads the merge base.
- A two-dot range reads its named base. When that base is the head itself, as in `feature..feature`, the diff is empty, so the lens is skipped with no paths and no tool is read.
- `melian probe` reads `origin/HEAD`, then `origin/main`, then `main`, as its base policy does.
- The containment script reads `MELIAN_PROBE_POLICY_COMMIT`.

A head that adds `probe.tools` gets no tool, and a head that removes it from a base that names it keeps the base's.

## Keys

The lens request's probing environment holds `tools` only when the base names any. A changed digest probes again, the same tools named in another order do not, and a base that comes to name a tool probes again. The tool's version and URL stay out, since the digest decides what runs, and so does the cache's path. The environment's new field moved the lens task from version 10 to 11, the lens document from 1 to 2 and the probe-rerun task from 1 to 2, so an older build cannot rerun a probe without the tools it named.

## Where it lives

`reviewChangeset` reads the base policy and checks every `probe.tools` name against the manifest once, before any lens runs, whatever triage decides and however little the range changes. It skips the check only for a review given no lens at all, which can never probe; the CLI always loads the built-in lenses, so that never happens there. When a level comes to probe, `probeRefusal` provisions the tools from the base: `ProbeTools.provision` reads each executable through the harness's `probeTools` seam, a `ProbeToolSource`, or `ToolProvisioning.open` when the harness names none, and records its SHA-256. `ProbeTools.copy` makes each probe's copy from a fresh read checked against that digest. A copy that fails is recorded in the `ProbingDocument`'s optional `unverified` field, so that document keeps version 3. `test/fixtures/probe-tools-previous/` reopens the store main wrote.

## What remains unproven

The real-sandbox test ran as root in a cloud container, where a mode-0 directory does not stop a removal, so `close()` removing a 0555 copy is proved on CI's non-root runner. The prober's brief now carries one line, generated from the base's `probe.tools`, naming the tools on its PATH.
