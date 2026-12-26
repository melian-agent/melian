# STORAGE-3. Domain objects over their JSON

Melian's classes, such as `Finding`, read and write JSON in three ways. `from(stored)` trusts Melian's own JSON and checks nothing. `parse(input)` checks any other input. `create`, or a named factory, builds from values in the program. Task inputs and stored documents hold JSON, never objects. A lens's version hashes its fields, without `file` and `nearer`.

Why: Pi Durable copies strict JSON. The order of keys changes fingerprints and lens versions, and that would post reviews again.

Serves: [promise 9](../promises.md).
