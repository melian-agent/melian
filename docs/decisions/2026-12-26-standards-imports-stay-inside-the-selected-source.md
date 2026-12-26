# TRUST-3. Standards imports stay inside the selected source

A standards file may import another file. When standards come from a revision, an import reads only files git tracks at that revision. It honours that revision's ignore files and the clone's local exclusions. When they come from the working tree, an import may read an uncommitted file but never an ignored one. Both refuse `melian.secrets.yaml`, `melian.local.yaml` and `.env*`, in any letter case, before reading. The lens's record names each refused import, and the review goes on.

Why: A nested AGENTS.md could import an ignored secrets file and send it to a model.

Decided: not recorded

Serves: [promise 16, 17](../promises.md).
