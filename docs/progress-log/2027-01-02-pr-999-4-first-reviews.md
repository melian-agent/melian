# Three faults the first reviews found in the Pi upgrade

On [pull request #999](https://github.com/melian-agent/melian/pull/999), at e9346a299. Each fix began with a test that failed there.

- **A conversation went on after its answer was recorded.** A valid walkthrough beside a malformed call in one turn cost a second request, and was thrown away if that request failed. Codex and seven of Melian's reviewers found it. The reviewers' own stop did not cover the walkthrough. One hook now ends any conversation once a tool asks, for both extensions, and the stop the reviewers had is gone, with the field it kept in the store.
- **A model's own words reached an error message.** Pi 1.12 prints the names a model gave its properties. A name that is not a plain word is now replaced, in the lens tools and in `report_verdict`.
- **A lens stopped on a limit it used to step past.** Pi 1.12 will not retry a Z.AI plan limit, and our copy of its list lacked it. Melian now asks Pi instead of keeping a copy.

[The spike report](../spikes/pi-durable.md) now covers 1.12.

The Claude review of record found the walkthrough's fault too, and two smaller things:

- **Two guides described Pi 1.1.** They now say how 1.12 counts a request the host died during, and that it opens a managed-effort request at `low`.
- **Three mutants counted as killed had only stopped a test file from loading,** which is no kill. Two now have a test that calls the code itself, `harness-docs.test.ts`. The code of the third is gone.

[The inventory of these fixes](2027-01-02-pr-999-fix-mutants.json) has 76 mutants: 75 killed by their named test, each run alone, and one equivalent.
