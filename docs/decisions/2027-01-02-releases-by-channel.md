# Releases go to `next` by themselves, and to everyone when a person says so

The maintainer ruled on 2 January 2027, his time, in the coordinator's session, [recorded on issue #1031](https://github.com/melian-agent/melian/issues/1031#issuecomment-8297448219): one package, `melian`, with the channels `next` and `latest`, and "We will trust our contributors to not release to everyone prematurely." How it is done is the builder's plan, which the coordinator agreed.

## Problem

Someone has to be able to use what was merged yesterday, or a fault waits for the release to be found. Everyone else must never get it by accident. And whoever can publish Melian can run code on every machine that installs it, so the right to publish must sit where no code under review, and no dependency, can reach it.

## Decision

**One workflow, `release.yml`, publishes both channels.** Once a day it publishes `main` as `next`, when its checks passed and `next` does not already hold that commit. It publishes as `latest` only when a person starts it. One line of the file chooses the channel, from how the run started. Nobody types it.

**Three jobs, and only one can publish.** The first makes the package, installs it and runs it, and holds nothing but the right to read the repository. The second takes the finished file and hands it to npm. It checks out nothing, and runs nothing of ours or of the package. The third installs the version from npm as a user does. The first keeps the file before it runs the package, so nothing the package does can change what is published.

**No token is stored.** npm trusts this file of this repository, in the GitHub Environment `npm`, and the publishing job proves that it is that. The Environment takes `main` alone, since a branch could hold a copy of the file with its checks removed. The run reads that setting first, and stops when it is wider: GitHub makes a missing Environment on first use, open to every branch.

**A daily version is numbered from npm,** `0.2.0-next.20270103.1`: the next minor version after the highest one released, the day, and the count that day. The repository keeps no number. It counts versions npm took down too, since npm never gives a number out twice. "Released" is the highest plain number there has been, not what `latest` names, which can be moved back.

**A promotion builds nothing.** It fetches the `next` version people used, changes its number, and compares every other file byte for byte, as packing does. So everyone gets what was tried, and its `gitHead` still names the commit it was built from. npm's own statement of origin names the promotion's run, on a later commit.

The number has to change. Moving `latest` to a number with `-next` in it would leave people who ask for "0.1 or later" without it, since npm never gives those a number with a `-`.

**A run says what it did.** Its summary names the version and the commit, or why there was nothing to publish, so a quiet day can be told from a broken one.

## What this gives up

- **Any writer can release to everyone.** That is the ruling. An agent does so only on the maintainer's word for that version, which AGENTS.md says.
- **A commit whose checks are still running waits a day.**
- **A fault in a dependency that runs while the package is made could change the package.** The lockfile's hashes, the two-day wait and no install scripts are what stand against it, as in every check we run.

## Rejected

| Way | Why not |
| --- | --- |
| Publish every merge | Twenty versions on a busy day, and each costs a run. |
| Build again for `latest` | Everyone would get a package nobody had used. |
| Move the `latest` tag to the `next` version | Above: its number. |
| Ask the maintainer to approve each promotion in GitHub | He ruled that contributors are trusted. |
| A stored npm token | Whoever reads it can publish from anywhere, until someone notices. |
