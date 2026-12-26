# STATIC-4. An Enola constraint forbids core importing the pipeline

This is about Melian's own code. Its committed Enola policy forbids `packages/core` importing `@melian-agent/pipeline`. It names the bare package and its slash subpaths, as well as imports that resolve into `packages/pipeline`.

Why: A rule on directories alone cannot resolve a workspace's package name, so an import by name passed clean.

Serves: none.
