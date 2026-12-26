# A plan names what it was computed from

Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), a lens whose floor is `skip` owes nothing, and the merge-base count is read with grafts off

Status: built for [issue #799](https://github.com/melian-agent/melian/issues/799), the first of three pull requests for [issue #775](https://github.com/melian-agent/melian/issues/775)'s owed-only round. It follows [the plan's third revision](https://github.com/melian-agent/melian/issues/775#issuecomment-7649857165) and the coordinator's answer of 2026-12-13, given in its message to the builder's session, that the plan's writer is trust code from the start. Neither is a ruling. The wording below is the builder's.

## Problem

A round that reviews only what is owed must learn what is owed before it runs any head code. The `plan` job, which holds no login, computes it, and the `round` job, which does, reads it. If the plan's bytes do not say what they were computed from, a plan for one head can steer the round of another.

Example: a plan computed for head H1 says `a.ts` is covered. The author pushes H2, which changes `a.ts`. A round of H2 handed H1's plan would skip `a.ts`.

## Decision

`melian coverage <range|#pr> --plan <file>` writes the plan, a JSON object in canonical form, so the same inputs give the same bytes. It writes nothing when the head shares no history with its base, and refuses a path that already exists. It takes a three-dot range or a pull request, and refuses a two-dot range: a two-dot range's merge base is its base, so a head with no history in common would still get a plan, and the maintainer ruled on 2026-12-13, in the coordinator's session, that a range with no merge base is refused. The caller names a path outside any checkout, reached through no link a checkout holds, from a process that has run no head code, since the checkout holds the head's files and so the head's links. Melian refuses the plain mistakes and promises nothing more. It refuses a path whose spelling, resolved against the working directory, lies in the checkout, whatever a committed link leads to. It also refuses one whose existing folder's real path lies there, as a link the caller made to the checkout does. These checks are not a boundary: the write opens the path by name after them, so no check on a name could be one. The plan names:

- `changeset`, the changeset ID;
- `base` and `head`, the revision's commits;
- `mergeBases`, every merge base of the base side and the head, sorted, from `git merge-base --all` with replace refs off and no grafts file. `Changeset.resolve` finds a three-dot range's base the same way, so the revision's diff and the count read one history;
- `policy`, the commit the policy was read from, the tier and the triage floor;
- `records`, what the store was: `dir:` or `git:`, the `melian/state` commit for `git:`, and the ID of every record the reader read;
- for each lens variant and changed file, the lens's name and version, the level the lens owes the file at, whether it is owed and why, and the records that cover it;
- the standing findings, with the IDs of the judgements that apply;
- the verifier candidates, each with every standing sighting of its finding as its record holds it.

The plan states these; it does not check them. Checking them is the second part's, [issue #805](https://github.com/melian-agent/melian/issues/805): `melian review --plan <file> --expect-plan <sha256>` reads the bytes once, hashes what it read, refuses a hash other than the one its caller computed, and refuses a plan whose changeset, base, head, merge bases, or policy commit, tier or floor differ from what the review resolves itself. The plan's hash is the key that decides the round acts on the plan its caller computed. Its row joins [the identity guideline](../guidelines/identity.md) with that part.

**A row names its lens by name and version.** A file moved between folders is covered by two variants of one lens name: the variant of the folder it left and the variant of the folder it entered. One can be covered while the other is owed, so a row keyed by name alone would give two rows the round could not tell apart. The version is the one `FilePolicies` already keys a variant's policy digest by, and the one `Lens.version` hashes from the lens's whole definition, its scope included. A match on a row's file, lens name and version decides which variant a round runs on that file. The plan's `v` stays 1: no reader of a plan has shipped, so no plan written without the version was ever read, and none needs a migration.

**A candidate's prose is data.** A candidate's finding was written by a lens that read an earlier head, which a writer chose. The verifier receives it quoted as data, as it receives any finding. Only a writer's head can plant such text, which is inside the boundary the maintainer accepted on 2026-12-11 ("accept") and 2026-12-12 ("leave it").

**A `skip` floor owes nothing.** A lens whose band for a file has the floor `skip` is not owed that file: the reader gives it no row. Triage can raise a lens above its floor and never lower it, so the owed level depends only on the base policy and the diff, and triage's choice never changes what is owed. In a round that reviews only what is owed, such a pair stays with triage, outside the plan's filter: triage may still raise that lens and run it, as today. The coordinator settled this as A5 of the attacking review on [issue #775](https://github.com/melian-agent/melian/issues/775#issuecomment-7648811604).

**An account fills only what no record holds.** A review's account fills a check only when no record of the round holds it. The exporter decides that with `checkIdentity`: a check other than a lens is one check by its name, and a lens only by its whole record, because two folder variants share a name. A round where the plan refused one variant, or triage skipped it, and the other ran, fills the one beside the other's record, and is honest. [The amendment of 2026-12-14](2026-12-14-an-account-fills-only-what-the-review-fills.md) sets what the readers check instead of comparing.

**A store read through git.** `--records git:<remote>` reads `melian/state` from that remote into the store's own repository, and never pushes. A missing branch is an empty store, so everything is owed. Any other failure to read it fails the command.

## Why

The hash binds the bytes; the bytes must bind the inputs. A plan that named only its findings and rows would hash the same for two heads whose answers happen to agree, and the round could not tell which head it was for. Naming the merge bases and the records lets the second and third parts, and a reader of an artefact, tell a stale plan from a forged one.

## What this gives up

- A plan holds paths, record IDs and the candidates' findings as their records hold them, snippets of file text included. It holds no other file text, and shares no text the store does not already hold.
- A plan that names a `dir:` store names a path on the machine that wrote it, which means nothing elsewhere.
- A run stopped while it writes leaves a partial plan, and the next run refuses the path, as it refuses any file there; the refusal tells the caller to delete the file or name another path (finding ae6dd45f7a2731a2). A partial plan is never read as a whole one: its hash is not the one a caller computed from a whole write, and it does not parse. The maintainer read it as a limit on 2026-12-15, in the coordinator's session: "808 truncated read", as [recorded on the pull request](https://github.com/melian-agent/melian/pull/808#issuecomment-7724310794).
- Two shapes of plan path pass the checks, and are known limits. Each needs a link on the caller's own machine that the caller chose to write through.
  - A link swapped between the check and the write: the plan path's folder, or a folder above it, is replaced by a link into the checkout while the policy and records are read, and the plan is written there (findings f5b416b14d46321c and 71de542d06019ab9).
  - A path that enters the checkout through the caller's own link to it and leaves through a link the head committed: the head then chooses where the plan goes (finding e9c63ad711a5e2bc).

  The head's files are fixed while the plan is computed, since no head code has run, so only a process on the caller's machine can swap a link. The write creates a new file only, and writes nothing but the plan. The job that writes a round's plan, [issue #775](https://github.com/melian-agent/melian/issues/775)'s third part, runs no head code. The coordinator stopped this class here on 2026-12-14, in its message to the builder's session; the maintainer has not yet read it.
