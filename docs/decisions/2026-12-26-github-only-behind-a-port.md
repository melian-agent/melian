# PUBLISH-1. GitHub only, behind a port; the CLI sets the commit status `melian/review`

GitHub is the only git provider. It sits behind a provider port in core. The CLI publishes a commit status, a mark GitHub shows on a commit, with context `melian/review`. Check runs are GitHub's richer form. They wait for Melian to run as a GitHub App, since a user's token cannot create them.

Why: A second provider is then a package, not a rewrite.

State: built (App and check runs not built)

Serves: [promise 1](../promises.md).
