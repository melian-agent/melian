# Main's version-17 verdicts, version-4 rounds and version-11 publication

`state.sqlite` was written by main's code at `cd578afb0` (Merge pull request #749), whose verdict document is version 17, round document version 4 and published document version 11.
The recorder, `write.ts`, is `stored-published-v10/write.ts` with the verdict and round documents printed too: it reviews the GitHub scenario, publishes it, dismisses the `null-dereference` finding, and publishes again through a fake GitHub.
`recorded.json` is what the recorder printed: the root conversation's ID, the revision, and each document with its version.

The recording ran in a detached worktree of that commit, with that worktree's own installation and `node --conditions=@melian-agent/source`.
No stored shape is written by hand. Do not re-record it with a later build.

The reopen test copies the file to a temporary directory and opens each document with this build's version.
Each reads back unchanged, and once rewritten the version main gave it refuses it.
