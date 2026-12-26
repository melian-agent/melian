# PUBLISH-14. The round comment comes from `melian-status-bot`, its body bound by a status

An Actions round posts its findings as a comment. The report job posts and edits it with `MELIAN_STATUS_TOKEN`, which only the `melian-round` Environment holds. After posting, it hashes the body GitHub stored. It sets a status `melian/round-comment` on `github.sha`, described `run <run ID> pull <number> body sha256 <hash>` and linked to the comment.

A builder reads a round comment only after the script in AGENTS.md passes. It checks:

- the author is `melian-status-bot`, by login and account ID 353727783;
- the run is a `workflow_dispatch` run of `melian-round.yml` on the default branch;
- the comment's marker names that run;
- the body hashes to the value in the newest such status, the one with the highest ID;
- that status's link is the comment's URL.

The script writes the body to the named file only on a match, and the builder reads that file alone. The bot's login grants no authority.

Why: `github-actions[bot]` identifies nothing. A writer could edit the bot's comment, or copy an older genuine body ([PR #431](https://github.com/melian-agent/melian/pull/431)).

Decided: maintainer 2026-11-08, a builder's session, [issue #323](https://github.com/melian-agent/melian/issues/323); the body status approved 2026-11-14, relayed by the coordinator; the link check and body file coordinator 2026-11-15

Serves: [promise 16](../promises.md).
