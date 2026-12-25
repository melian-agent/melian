# Issue 489: fix the findings of the round on the merged head

Builder agent: [the Melian round](https://github.com/melian-agent/melian/pull/536#issuecomment-7254076296) on `874276334`, the head after merging main, blocked on one finding and raised seven acknowledges. Each fix began with a test that failed on that head for the reported reason.

- `920051012`: a lens a preference file moves to another tier now has each model's own level judged against the guarded tier it left, as a lens moved onto a lens route already did. Before, a fallback entry that named a level the committed tier did not give it ran unrefused.
- `17cf55964`: the pipeline guideline names lens task version 10 and verification task version 7, the versions the merge took.
- `56b5eb6ce`: a YAML syntax error keeps the parser's line breaks and caret, and escapes every other control character. A newline in a key or model name from the file is still escaped, so a quoted value cannot forge a line.
- `0e0594719`: a lens refused for a probe gap never ran, so its marked lineage no longer names the level a model answers at. Before, the round's account refused that lineage and the record export threw.
- `89e3aa330`, `8b93e1480` and `6917ef74e` add the tests the round found missing: a verifier that borrows a lens route with no plan, a light fallback's walkthrough at its own level, and a prober's fallbacks at their own level or the route's.

Every mutant was run by hand against its named test alone, and each test passed unmutated first. The retier guard: 5 of 5 killed. The YAML error: 5 of 5 killed. The unran lineage: 5 of 5 killed. The borrowed verifier route, the walkthrough level and the prober's levels: 1, 1 and 3 mutants, all killed. The melian.yaml notice stays for the maintainer to read.
