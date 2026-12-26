# LENS-16. Graph tools over the verified snapshot, and one argument bound

Enola is a tool that builds a graph of which code calls which. `graph_definitions`, `graph_references`, `graph_impact` and `graph_callees` answer from its verified snapshot of the head, at the key stored for the lens. They refuse another tree's graph, start no process, cut output at 48 KiB, count against the tools budget and quote names.

`graph_impact` walks resolved calls and instantiations, up to 3 levels and 200 callers. "an empty answer says the callers are unknown, not none". A lens opts in through `tools:`, as only Melian's design lens does.

Every read tool refuses arguments over 8 KiB of JSON, or 64 KiB for `read_diff`. It passes Pi's error on without repeating the arguments.

Why: Lenses spent a call per search hit to follow calls.

Decided: maintainer 2026-10-24 (Pi tools, not MCP or CLI) and 2026-10-26, places not recorded

Serves: [promise 18, 19](../promises.md).
