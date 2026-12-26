# TOOLING-18. The Node floor follows the npm libraries

All nine packages and their lockfile entries declare `"node": "^22.22.2 || ^24.15.0 || >=26.0.0"`.

Why: `@npmcli/config` and `npm-registry-fetch` require it, and `engine-strict` made `npm ci` fail on Node 22.19.

Decided: maintainer 2026-12-05 (cs), [pull request #678](https://github.com/melian-agent/melian/pull/678); the doctor check is the coordinator's choice

Serves: none; it says how the team works.
