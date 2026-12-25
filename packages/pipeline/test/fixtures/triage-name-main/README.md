# Triage's request on a route of one model, before the decider was named for its whole route

Recorded at `be1eeebec`, the head of [pull request #648](https://github.com/melian-agent/melian/pull/648) before its fix named `RouteTextModel` for every model of its route, by running `capture.mjs` from that tree's root with `--conditions=@melian-agent/source`. That build's own `RouteTextModel`, `FallbackDecider` and `triageRequest` wrote `recorded.json`, on a fake model only.

It holds the decider's name and version and the triage request, apart from `code`, `packages` and `identified`. Those name the build, and any edit to triage's code changes them, so a stored decision re-asks once across such an edit by design. The rest is what a route decides, and `triage-name-reopen.test.ts` checks that a route of one model still asks exactly that.
