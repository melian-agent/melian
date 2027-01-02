# A review keeps a change's tsconfig.json from writing files

For [issue #1048](https://github.com/melian-agent/melian/issues/1048). [The pipeline guideline](../guidelines/pipeline.md) says how.

- **One case, before and after.** A change sets `"incremental": true` and `"tsBuildInfoFile": "/home/me/notes.txt"`. Before: `melian review` passed, and the notes held the compiler's build information. Now: nothing is written, and the change's type errors are still reported.
- **Turning it off was tried first.** `--composite false` stopped the writing, and with it `TS6307`, an error that only a composite project reports. So the file is sent to `/dev/null` instead.
- **What was looked at:** each setting of tsc 5.9.3 and 7.0.2 that takes a path, by hand. Biome and Enola were traced with a hostile change, and wrote only their own files.
- **By hand:** the command is in a file the mutant lister leaves out, since it sends signals. Five mutants of it each fail a named test: each setting left to the change, neither passed on, no link, and build information turned off in place of redirected.
