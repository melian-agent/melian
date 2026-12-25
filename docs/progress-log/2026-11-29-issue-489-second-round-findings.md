# Issue 489: fix the findings of the second round on the merged head

Builder agent: [the second Melian round](https://github.com/melian-agent/melian/pull/536#issuecomment-7255059765) on `b46d5b77d` passed, with six findings to acknowledge. This pass fixes five of them. Each code fix began with a test that failed on that head for the reported reason.

- `01d5dcb1d`: each line of a YAML syntax error after its first now begins behind the message margin. Before, a folder name or quoted line holding a newline could start a line at the left margin and forge a finding line.
- `624d37922`: the two refusals that say a fallback "runs X at thinking" now escape the model's name, as the other refusals do.
- `bfe8852ec`: the example route in the design document now names a level for heavy. Its fallbacks name levels, so without it the example failed to load. The fixed example was checked by loading it through `loadConfig`.
- `10af323c6`: the pipeline guideline's tier reasoning names verdict documents version 16.
- `b2a33a155`: the live lens entry is tested with a `MELIAN_EVAL_FALLBACK` it accepts. One fallback names its level and one is bare, and the test checks the level each model was asked at.

Every mutant was run by hand against its named test alone, and each test passed unmutated first. The YAML margin: 6 of 6 killed. The escaped refusals: 2 of 2 killed. The live entry: 4 of 4 killed. Those were the fallbacks dropped from the run, the run's condition forced, the level check forced, and its `&&` swapped for `||`. The melian.yaml notice stays for the maintainer to read.
