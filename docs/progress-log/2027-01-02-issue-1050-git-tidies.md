# No test's git packs what the test is about to delete

For [issue #1050](https://github.com/melian-agent/melian/issues/1050). A standards test failed at random on [pull request #1039](https://github.com/melian-agent/melian/pull/1039), which does not touch it.

- **Before,** newer git, such as CI's 2.55, could pack a test repository's objects by itself after a commit. Ten tests in eight files make an object unreadable by deleting its loose file, and another moves one away. Once packed, the object stays readable, and the test fails on something else. Running `git gc` just before the deletion gave CI's failure every time. **After,** the git settings those eight files share turn automatic maintenance off.
- The core and pipeline fixtures each held a copy of those settings. The pipeline's now takes core's, so there is one place to change them.
- `packages/core/test/fixtures.test.ts` holds it: 800 files over four commits stay loose where git is set to pack after any commit. With maintenance left on, both its cases fail.
- No source file changes, so none that guards trust or durability.
