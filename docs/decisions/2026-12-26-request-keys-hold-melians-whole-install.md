# STORAGE-8. Request keys hold Melian's whole install

`Install.read` (`installed-packages.ts`) walks every `node_modules` tree Node would search beneath Melian's install, and hashes each package's manifest or link. The keys of lenses, the mutant lister, checks, adjudication, verification, the walkthrough and triage hold two results, `packages` and `identified`.

An install is unidentified when it has a link out of the project, Yarn PnP or a `.zip`, an entry that cannot be read, or more than 50,000 directories (`maxInstallDirectories`). It reuses nothing, not even its own interrupted lens task. One accepted gap: after a crash, a model task made on another unidentified install with the same digest can be resumed here.

Why: Packages that Melian's dependencies pull in moved under one Melian release, so stale runs were reused.

Decided: coordinator on 2026-11-20, [issue #470](https://github.com/melian-agent/melian/issues/470); maintainer confirmed whole-install key and no resume on 2026-11-21 (cs), and accepted the gap 2026-11-29 (cs), [PR #667](https://github.com/melian-agent/melian/pull/667)

Serves: [promise 7, 13](../promises.md).
