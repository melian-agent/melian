# End the first review promptly and explain its setup

A review used to wait for Pi’s five-minute connection timer after writing its answer. The CLI now releases sessions when the command ends. A provider error during cleanup leaves the command’s result intact.

A review used to print six old Biome notes in untouched files in full. It now gives one count and points to `melian findings`. Both names of a renamed file count as touched. Important findings keep their own section. The stored verdict and publication stay the same.

Doctor now shows a model example, reports a missing TypeScript project when its skip matters and warns if mutation has no production TypeScript. It uses the same tier expansion and production path rule as review. See [the first review guide](../first-review.md).
