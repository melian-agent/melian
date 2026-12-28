# A folder named as a policy file

For [pull request #956](https://github.com/melian-agent/melian/pull/956). The round on ded388152...37d44dc91 did not block, and left five findings to acknowledge.

- 03a92d79596caa30, 488e4e8db400958e, 4ad14bc2fc6bf00a and 04723b16d76b7129 are one defect. A folder named `melian.yaml` cannot be read as a policy, and stopped the review before the last pass. The last pass skipped it. It stops the review again, by a test that failed first. The verifier refuted the last of the four as harmless.
- 5d7ced3177854394 is left. A name that is not UTF-8 is quoted as git quotes it, and a file can be named with those very characters. Only the message could mislead: the review stops for both.

The verifier's notes named three gaps, and each has a test: a file in a folder with no policy of its own, a folder whose name only starts as a policy's folder does, and a name that is not UTF-8, which must count without asking.

The advisory 0f2ea67fc55617e2 was right that no test read a policy that could not be read. The new one does.

[2026-12-27-merge-the-base-first-policy-folder-mutants.json](2026-12-27-merge-the-base-first-policy-folder-mutants.json) names the two mutants of the lines this pass changed. Both are killed, each run alone against its named test.
