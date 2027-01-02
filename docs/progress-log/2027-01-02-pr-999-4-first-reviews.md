# Three faults the first reviews found in the Pi upgrade

On [pull request #999](https://github.com/melian-agent/melian/pull/999), at e9346a299. Each fix began with a test that failed there.

- **A conversation went on after its answer was recorded.** A valid walkthrough beside a malformed call in one turn cost a second request, and was thrown away if that request failed. Codex and seven of Melian's reviewers found it. The reviewers' own stop did not cover the walkthrough. One hook now ends any conversation once a tool asks, for both extensions, and the stop the reviewers had is gone, with the field it kept in the store.
- **A model's own words reached an error message.** Pi 1.12 prints the names a model gave its properties. A name that is not a plain word is now replaced, in the lens tools and in `report_verdict`.
- **A lens stopped on a limit it used to step past.** Pi 1.12 will not retry a Z.AI plan limit, and our copy of its list lacked it. Melian now asks Pi instead of keeping a copy.

[The spike report](../spikes/pi-durable.md) now covers 1.12.
