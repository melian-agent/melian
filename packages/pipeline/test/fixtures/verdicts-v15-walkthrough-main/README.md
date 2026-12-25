# Main's version-15 verdict document, with a walkthrough

Recorded from production code at `c4c856a0`, `main` after the walkthrough recorded the light route that wrote it and before it was stored by its request's key, using fake models only, with that commit's own install.
A recording test resolved a two-commit repository from `test/fixtures/repo.ts`, stored a pull-request provenance whose plan routes the light tier to one scripted model, and ran `summarizeReview` once on that model, which wrote a walkthrough under the route `faux/scripted@`.

`previous.sqlite` is the closed SQLite store after that run. `recorded.json` holds the commit, the revision key, the root conversation, and the verdict document as main read it back.

The recording test is kept outside the repository.
