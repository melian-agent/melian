# Issue #805: the last read's lesser items

[Pull request #857](https://github.com/melian-agent/melian/pull/857)'s decision takes in the last read's lesser items. The relay leaves a batch's own record IDs out of the basis equality, so a partly landed relay can be repeated. The reader takes a claim's `probed` only where its round names each record. (a1) writes `probed` and confirms the version 5 path in code. A record that lands by another route during a round is named as a cost.
