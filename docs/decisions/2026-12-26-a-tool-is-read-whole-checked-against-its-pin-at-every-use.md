# TOOLING-9. A tool is read whole, checked against its pin at every use, and never deleted

**The cache.** `ToolCache.open(root, { fetch })` and `materialise(tool, platform)` are its interface. A download is read whole into memory, at most 128 MiB. It is written to a temporary file only once its SHA-256 matches the pin, then renamed. The archive is kept. Every use hashes it again, extracts the program in memory and compares it with the cached one.

The file is read whole because the undici in Node 22 and 24 crashes when a connection closes on a paused download. The source allows a streaming write once every Node that CI runs has undici 8.4.1. CI now runs Node 26 alone, so that is met, but Melian still installs on 22 and 24. Keep the whole read while it does (coordinator to confirm).

**With a token.** When the host passes `GITHUB_TOKEN` or `GH_TOKEN`, Melian downloads through GitHub's release API. It never takes one from `process.env` by default. It finds the asset whose `browser_download_url` equals the pin and downloads it by ID. It follows the redirect without the token. The pinned SHA-256 still decides: a mismatch or an oversized file is refused, not retried.

Why: A side file anyone could write let a replacement authenticate itself. GitHub's public release URLs returned HTTP 504 on 2026-11-08, and every round read not reviewed.

Decided: the whole read maintainer 2026-11-15 (cs), [issue #430](https://github.com/melian-agent/melian/issues/430), "agree"; the release API maintainer 2026-11-08, [issue #345](https://github.com/melian-agent/melian/issues/345); the rest not recorded

Serves: [promise 17](../promises.md).
