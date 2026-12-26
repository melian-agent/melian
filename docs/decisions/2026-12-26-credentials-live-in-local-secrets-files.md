# CONFIG-9. Credentials live in local secrets files; committed policy holds nothing that executes

**The two files.** `melian.secrets.yaml` sits in the clone, ignored by git, with mode 0600. It holds literal or environment sources only. Melian never reads it through a symlink, and refuses it if git tracks it under any letter case of its name. The second is a user-level secrets file.

**Commands.** A source that runs a command works only from the user-level file, and only when all of these hold: the user owns the file, its mode is 600, nobody else can write its directory unless the directory is sticky, and the directory is no symlink and does not lead into the checkout.

**Order.** Secrets files, then Pi's store, then the environment. Routes name models, never credentials.

**Bearer tokens.** Melian never refreshes one. If the token is a JWT, its `exp`, read unverified, sets its expiry when that is at most 30 days ahead. Otherwise it has a rolling one-hour lease. Within seven minutes of expiry it is unusable. Pi's login applies only after all bearers are exhausted. A planned bearer that is unusable fails the review rather than swap to Pi's login.

Why: A committed file that executes is a supply-chain hole, and a stale bearer must not bypass a usable one.

Serves: [promise 10, 17](../promises.md).
