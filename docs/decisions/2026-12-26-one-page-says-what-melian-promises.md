# One page says what Melian promises

Status: the maintainer asked for it on 2026-12-26, in the coordinator's session: "draft the promises page, and lets do 887 as a priority to compress the decisions to ensure consistency between the two". He read the draft that day and wrote "reviewed promises and they look good, I would add one more -- melian combines the power of deterministic sast and agents to bring the best of both worlds". That one is promise 19.

Choice: [promises.md](../promises.md) says what Melian must do for the people who use it, as outcomes in plain words. Only the maintainer changes it, and it never passes two pages. Where a decision disagrees with it, the decision is wrong, or the page is changed first. An issue that changes what Melian does names the promise it serves. A reader who has seen only the page and the plan checks the plan before it is built, and again if the work reaches twice its estimate. A question for the maintainer names the promise at stake.

Why: the design had grown past what anyone can hold in mind. The decision log held 482 files, about 381,000 words, and 219 of them amend another. So work was reasoned from the last decision and not from the aim. Example: a rule meant to take about 250 lines, on which reviews to distrust after planted text, grew to 2,100 lines of matching one text to another. A rule of a few lines did the same job, and nobody had asked for one.

The page is a goal, not a report. Some promises are not kept yet. Among them, a finding is not yet answered in one command from any machine ([issue #889](https://github.com/melian-agent/melian/issues/889)), a full review still takes silence for a fix ([issue #914](https://github.com/melian-agent/melian/issues/914)), a local review does not yet count on GitHub ([issue #737](https://github.com/melian-agent/melian/issues/737)), and Melian does not yet remember what it learns.

[Issue #887](https://github.com/melian-agent/melian/issues/887) then shortens the decision log to match it, in a pull request of its own.
