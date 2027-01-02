# A review keeps a change's tsconfig.json from writing files

For [issue #1048](https://github.com/melian-agent/melian/issues/1048). [The pipeline guideline](../guidelines/pipeline.md) says how.

- **One case, before and after.** A change sets `"incremental": true` and `"tsBuildInfoFile": "/home/me/notes.txt"`. Before: `melian review` passed, and the notes held the compiler's build information. Now: nothing is written, and the change's type errors are still reported.
- **Turning it off was tried first.** `--composite false` stopped the writing, and with it `TS6307`, an error that only a composite project reports. So the file is sent to `/dev/null` instead.
- **The first form let type errors through on an older tsc.** It left `--incremental` out, and tsc 5.5 then refused the other option and checked no types. All four first reviews found it. It had been tried on 5.9.3 and 7.0.2 alone. It is now tried on thirteen versions, and four were run through a whole review of a project that has them installed: 4.0.8, 4.1.6, 5.5.4 and 5.8.3.
- **What is lost:** two errors about build information itself, `TS6377` and `TS6379`. The guideline says when each comes, and why no person misses them.
- **Biome and Enola** were traced with a hostile change, and wrote only their own files.
- **By hand:** the command is in a file the mutant lister leaves out, since it sends signals. Twelve mutants of the new lines each fail a named test.
