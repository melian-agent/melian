# Issue #805: five holes closed in the decision

The first reviews of [pull request #857](https://github.com/melian-agent/melian/pull/857) found five ways the decision let a reader trust more than it should. The coordinator agreed on 2026-12-20 that each makes a reader stricter, and wrote them in:

- every round whose account names a basis is read at it, so a stored round that read only owed files counts every finding standing at the basis;
- `--owed-from git:` refuses a store that is not the pull request's own repository, and a range review reads only a `dir:` store;
- `--owed-from` refuses a fork's pull request, by the shared-record decision's rule 6;
- the relay no longer leaves the batch's IDs out of its check against the tip: a record past the basis must be the batch's own and no other round's, and a repeat of a partly landed relay still lands the rest;
- a `dir:` basis backs nothing for any later reader.

The probing-rerun finding waits on the maintainer.
