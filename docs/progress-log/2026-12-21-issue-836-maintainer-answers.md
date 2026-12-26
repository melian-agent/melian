# Issue 836: the maintainer's answers in the as-built amendment

[Pull request #878](https://github.com/melian-agent/melian/pull/878), for [issue #836](https://github.com/melian-agent/melian/issues/836).

The maintainer answered the amendment's open questions on 2026-12-21, in the coordinator's session, as the coordinator recorded [on the pull request](https://github.com/melian-agent/melian/pull/878#issuecomment-7898127681) and [again](https://github.com/melian-agent/melian/pull/878#issuecomment-7898336327). [The as-built amendment](../decisions-archive/2026-12-20-the-docker-adapter-as-built.md) now records each answer with its date and place, and no clause awaits him:

- The kernel check runs in the official busybox image, pinned by digest: "836 pinned public image".
- A container gets the host's CPUs up to four: "878 cap cpus". `docs/design.md` drops its note that the cap awaited him.
- `docker info`'s single read is a named limit: "878 accounting on owner".

The pass also splits the long sentences the range round on `5df4c72...dbb6539` flagged.

The range round on `dbb653969...3c155d8` raised five advisories, and a second commit answers four. `docs/design.md` names the public busybox image and the single read of the accounting flags, the comment on `dockerSettings.checkImage` no longer says the image awaits an answer, and the CPU section no longer says every host opens, since the memory condition still refuses one. The fifth asked for the answers in a new decision file. The as-built amendment is this pull request's own and has not merged, so it records them in place.
