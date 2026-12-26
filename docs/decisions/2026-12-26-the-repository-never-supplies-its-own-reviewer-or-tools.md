# TRUST-4. The repository never supplies its own reviewer or tools

Static tools such as Biome and tsc come from the checkout's lockfile install or from Melian's own install. They never come from the tree under review. The skills that let a coding agent call Melian run only the `melian` on the user's `PATH`. They never run one built, installed or found in the checkout. Only `melian doctor` is approved in advance.

Why: A repository under review must not supply what judges it.

Serves: [promise 15, 17](../promises.md).
