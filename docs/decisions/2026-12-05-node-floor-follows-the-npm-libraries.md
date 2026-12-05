# The Node floor follows the npm libraries

Status: the maintainer ruled on 2026-12-05, in the coordinator's session, as [the coordinator's comment on pull request #678](https://github.com/melian-agent/melian/pull/678#issuecomment-7428002441) records. His answer is his read of the nine `engines` lines in the `package.json` files and the lockfile. Having `melian doctor` check the same range is the coordinator's choice of approach, not a ruling.

## Problem

[Pull request #678](https://github.com/melian-agent/melian/pull/678) added the npm libraries that fetch a dependency the head pins. `@npmcli/config` 11.2.1 and `npm-registry-fetch` 20.0.2 require Node `^22.22.2 || ^24.15.0 || >=26.0.0`. Melian still advertised `>=22.19.0`. With `engine-strict=true`, `npm ci` on Node 22.19.0 then fails with `EBADENGINE`, though Melian claims to support that version. Round six raised it four times.

## The rule

Every one of Melian's nine packages, the root included, declares `"node": "^22.22.2 || ^24.15.0 || >=26.0.0"`, and so do their lockfile entries. Node 23 and 25 drop out, as they already had for Vitest. `melian doctor` asks `semver` whether the running Node satisfies that range, read from one constant that a test holds equal to the root's `engines.node`.

## What it gives up

A user on Node 22.19 to 22.22.1, or 24.0 to 24.14, must upgrade Node before installing Melian.
