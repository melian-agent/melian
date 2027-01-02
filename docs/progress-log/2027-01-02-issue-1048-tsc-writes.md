# A review keeps a change's tsconfig.json from writing files

For [issue #1048](https://github.com/melian-agent/melian/issues/1048). [The pipeline guideline](../guidelines/pipeline.md) says how.

- **One case, before and after.** A change sets `"incremental": true` and `"tsBuildInfoFile": "/home/me/notes.txt"`. Before: `melian review` passed, and the notes held the compiler's build information. Now: nothing is written, and the change's type errors are still reported.
- **Turning it off was tried first.** `--composite false` stopped the writing, and with it `TS6307`, an error that only a composite project reports. So the file is sent to `/dev/null` instead.
- **The first form let type errors through on an older tsc.** It left `--incremental` out, and tsc 5.5 then refused the other option and checked no types. All four first reviews found it. It had been tried on 5.9.3 and 7.0.2 alone. It is now tried on thirteen versions, and four were run through a whole review of a project that has them installed: 4.0.8, 4.1.6, 5.5.4 and 5.8.3.
- **What is lost:** one error about build information itself, `TS6377`. The guideline says when it comes. `TS6379` was lost too until the next round showed that a change can cause it with no policy notice, through a file that `tsconfig.json` extends under another name.
- **Biome and Enola** were traced with a hostile change, and wrote only their own files.
- **By hand:** the command is in a file the mutant lister leaves out, since it sends signals. So sixteen mutants of the new lines were made by hand, on the code of this entry's last commit. Each test passed unmutated and failed mutated, run alone. All are in `packages/pipeline/test/static.test.ts`, under "a head whose configuration tells tsc to write".

| Mutant | Test that fails |
| --- | --- |
| Build information left to the head | writes nothing of its build information, itself, and still reports its errors |
| No `--noEmit` | writes nothing of its output, itself, and still reports its errors |
| No `--incremental` | gives tsc a link to /dev/null in its scratch folder for build information, and says it is wanted |
| `--incremental` always | still reports a composite project that turns incremental off, in a file it extends |
| Clash never seen | still reports a composite project that turns incremental off, in a file it extends |
| Trace left to the head | writes nothing of a trace, itself, and still reports its errors |
| Trace sent to the scratch tree | gives tsc a link to /dev/null in its scratch folder for build information, and says it is wanted |
| No link | gives tsc a link to /dev/null in its scratch folder for build information, and says it is wanted |
| Link in the reviewer's checkout | gives tsc a link to /dev/null in its scratch folder for build information, and says it is wanted |
| `ln` found through PATH | takes no `ln` from the head where PATH starts with tree/bin |
| A failed link passes | fails and runs no tsc where the link cannot be made |
| Turned off, not sent to /dev/null | still reports what only a composite project checks |
| Settings not passed | writes nothing of a trace, through a project it references, and still reports its errors |
| No oldest version | fails for tsc 4.0.8, which would check no types |
| 4.1.0 refused | runs tsc 4.1.0 |
| Pre-releases refused | runs tsc 5.0.0-dev.20221108 |
