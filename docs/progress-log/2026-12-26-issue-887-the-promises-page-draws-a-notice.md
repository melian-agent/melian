# A change to the promises page draws a notice

For [issue #887](https://github.com/melian-agent/melian/issues/887). `melian.yaml` lists `docs/promises.md` among the files whose every change blocks until a person has read it. Only the maintainer changes that page, and plans are checked against it, so a pull request that reworded a promise could otherwise approve its own plan.

Two lenses found the gap on [pull request #923](https://github.com/melian-agent/melian/pull/923), which adds the page. This lands straight after it: before, the notice would hold the page itself.
