# The coordinator reads changes to the macOS test list

Status: ruled by the maintainer on 2026-12-24, in the coordinator's session: "874 test list read. also this doesn't require my approval from now on, delegated to you."

Amends: [What the coordinator may do for the maintainer](2026-11-28-what-the-coordinator-may-do-for-the-maintainer.md), that every policy notice is his to read: the coordinator may read one on `scripts/macos-tests.json`

Problem: `scripts/macos-tests.json` lists the tests that run on macOS. Any pull request that adds a test Linux skips must change it, and each change raises a policy notice that waited for the maintainer. Example: [pull request #874](https://github.com/melian-agent/melian/pull/874) and [pull request #878](https://github.com/melian-agent/melian/pull/878) each waited for him to read a few added file names.

Choice: the coordinator reads a policy notice on that one file and records the read on the pull request, quoting the lines. It tells the maintainer the same day, in one line. It never reads one on a pull request it wrote.

What it costs: the coordinator's read is the only guard on this file. An entry under `allowed` tells the macOS check to accept that a test did not pass there, and removing a file stops its tests from running there at all. So the coordinator reads each of those for its reason, and takes any it doubts to the maintainer.
