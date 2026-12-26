# TOOLING-7. `melian doctor` warns on what it cannot know, within ten seconds

Doctor says what is not set up before a review is paid for. It takes no pull request and never fetches. It reads committed policy from local `origin/HEAD`, then `origin/main`, then `main`, then `HEAD` with a "base unknown" warning. It warns that a local `main` may be stale. Looking up the viewer and its permission on the repository shares ten seconds, parsing included. Past that it stops and warns. An unknown or non-writing permission, a stale `main` and an unknown base each warn and leave exit 0.

Why: A connection that hangs must not hold doctor open.

Serves: [promise 20](../promises.md).
