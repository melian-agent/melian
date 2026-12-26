# [Issue #807](https://github.com/melian-agent/melian/issues/807): the decision before code

[Issue #807](https://github.com/melian-agent/melian/issues/807) makes the host's three readers of a dismissal follow the maintainer's ruling R3: a dismissal holds only while the code it cites is untouched. The first pushes carry [the decision](../decisions-archive/2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md) alone, for the coordinator's review before any code.

After [an independent design review](https://github.com/melian-agent/melian/pull/858#issuecomment-7875745788), the maintainer answered three questions on 2026-12-20, [recorded on the pull request](https://github.com/melian-agent/melian/pull/858#issuecomment-7875921010):
- a dismissal rests on the lines its finding cites, mapped through the diff, not on whole files;
- a sighting that cites less than its dismissal is still covered;
- `melian dismiss` takes only the newest revision.

The regions come from the sighting each dismissal already stores, so no stored shape changes. The coverage reader's rule moves to regions in a second issue, after [pull request #847](https://github.com/melian-agent/melian/pull/847) merges.

The coordinator counted 530 dismissals in the maintainer's host stores on 2026-12-13. 516 of them have no kind and hold nowhere under this rule.
