# The shared store keeps a merged pull request's records for 14 days

Amends: [the shared record branch retires the records of finished pull requests](2026-11-21-shared-tip-retires-finished-pull-requests.md), how long the tip keeps a merged pull request's records, how the job learns which merged, and how the warning shows

The maintainer answered on 1 January 2027 (his time), in the coordinator's session, on [issue #617](https://github.com/melian-agent/melian/issues/617): 14 days in place of 30, and the smaller warning. What he agreed in November for a reader, "archived" and the commit that removed the records, stands. The rest is the builder's, from [the plan](https://github.com/melian-agent/melian/issues/617#issuecomment-8262329858) and [its correction](https://github.com/melian-agent/melian/issues/617#issuecomment-8262363091). It keeps [promises 5, 7 and 8](../promises.md), which all read this store.

## Problem

Every pull request's status is decided from `melian/state`, and every call fails once its tip passes 256 MiB. On 31 December 2026 the tip held 135.8 MiB, 131 of it from merged pull requests, and merged work added 6 to 7 MiB a day. It would have been full between 17 and 22 January.

At 30 days it would settle at 176 to 218 MiB. That is always past half, so the warning the maintainer ruled would never go off, and one busy month would fill it. At 14 days it settles at 85 to 105 MiB.

## Choice

**A merged pull request's records leave 14 days after it merged, or after the last write to them, whichever is later.** A late dismissal or review of an old pull request so keeps its records for 14 days more. The job asks git when the branch last changed each folder, by its commits' dates, and `retire` asks again on the tip it removes from. It does not compare the folder with what the branch held 14 days ago: records removed and then written back look the same, and Codex's review of [pull request #992](https://github.com/melian-agent/melian/pull/992) found the first build removing them again at once.

**`melian records prune` finds them, and `--apply` removes them.** A folder's name is a hash of its pull request's number. So the command hashes every number up to the newest, matches the names, and asks GitHub for each one it matched. It reads no list of pull requests, so no page of one can be missing. `GitRecordStore.retire` does the removal, as the November decision sets out.

**It removes what it may, then fails where a person is needed.** That is a folder that is no pull request's, one GitHub gives no answer for, one with a cell, any file Melian did not write, wherever it sits, and a tip still past half of any limit.

**A daily workflow runs it,** `.github/workflows/melian-state-prune.yml`, on the default branch's code. It holds a token that writes contents and reads pull requests, no secret and no Environment. The check that rulesets keep the default branch and `melian/state` moves to `scripts/state-rulesets.sh`, which this job and the round's record job both run.

**The warning is that job failing, and a line in `melian doctor`.** Doctor covers a job that stopped running. [Pull request #645](https://github.com/melian-agent/melian/pull/645) read the size in every round to put it in the comment. It was closed.

## What this gives up

- **A repository that is renamed** changes the hash of every folder name. The job then keeps each older folder, and fails and names it, until a person decides.
- **A round's comment does not say how full the store is.**
- **A review that has only read leaves no trace,** so the job can remove an old pull request's records while one runs. GitHub's own review refuses a closed pull request. On a person's machine, the write is refused when the records it rests on have gone, and says to review again.
- **Commit dates are a writer's to set.** A wrong clock could hide a late write. It could only cost the records of a pull request that merged 14 days ago, and history keeps them.
- **Open pull requests alone could fill the store.** They held 3 MiB. Then the job fails with nothing to remove, and a person decides.
