# A review keeps a change's tsconfig.json from writing files

For [issue #1048](https://github.com/melian-agent/melian/issues/1048). [The pipeline guideline](../guidelines/pipeline.md) says how.

- **One case, before and after.** A change sets `"incremental": true` and `"tsBuildInfoFile": "/home/me/notes.txt"`. Before: `melian review` passed, and the notes held the compiler's build information. Now: nothing is written, and the change's type errors are still reported.
- **Turning it off was tried first.** `--composite false` stopped the writing, and with it `TS6307`, an error that only a composite project reports. So the file is sent to `/dev/null` instead.
- **The first form let type errors through on an older tsc.** It left `--incremental` out, and tsc 5.5 then refused the other option and checked no types. All four first reviews found it. It had been tried on 5.9.3 and 7.0.2 alone. It is now tried on thirteen versions, and four were run through a whole review of a project that has them installed: 4.0.8, 4.1.6, 5.5.4 and 5.8.3.
- **The second form hid errors about a project's own settings.** It turned `--incremental` on for every project. Two rounds each found an error that this hid, `TS6379` and then `TS5069`. Now no setting is turned on, and build information is sent away only in a project that writes some. Over 2,750 mixes of settings and versions, each compared with plain `tsc --noEmit`, nothing was written and every error code was the same.
- **What is lost:** one error about build information itself, `TS6377`, where a project and one it references would write the same file. The guideline says when it comes.
- **Biome and Enola** were traced with a hostile change, and wrote only their own files.
- **By hand:** the command is in a file the mutant lister leaves out, since it sends signals. So eighteen mutants of the new lines were made by hand, on the code of this entry's last commit. Each test passed unmutated and failed mutated, run alone. All are in `packages/pipeline/test/static.test.ts`, under "a head whose configuration tells tsc to write".

| Mutant | Test that fails |
| --- | --- |
| Build information left to the head | writes nothing of its build information, itself, and still reports its errors |
| Redirected in every project | gives tsc no setting for build information where a project says nothing of it |
| Redirected where the project names the setting | gives tsc no setting for build information where a project turns it off |
| `incremental` not read | gives tsc a link to /dev/null in its scratch folder for build information where a project is incremental |
| `composite` not read | gives tsc a link to /dev/null in its scratch folder for build information where a project is composite |
| Both needed, not either | gives tsc a link to /dev/null in its scratch folder for build information where a project is composite with incremental off |
| `--incremental` forced on | still reports a composite project that turns incremental off, in a file it extends |
| No `--noEmit` | writes nothing of its output, itself, and still reports its errors |
| Trace left to the head | writes nothing of a trace, itself, and still reports its errors |
| Trace sent to the scratch tree | gives tsc a link to /dev/null in its scratch folder for build information where a project is incremental |
| No link | gives tsc a link to /dev/null in its scratch folder for build information where a project is incremental |
| Link in the reviewer's checkout | gives tsc a link to /dev/null in its scratch folder for build information where a project is incremental |
| `ln` found through PATH | takes no `ln` from the head where PATH starts with tree/bin |
| A failed link passes | fails and runs no tsc where the link cannot be made |
| Turned off, not sent to /dev/null | still reports what only a composite project checks |
| No oldest version | fails for tsc 4.0.8, which would check no types |
| 4.1.0 refused | runs tsc 4.1.0 |
| Pre-releases refused | runs tsc 5.0.0-dev.20221108 |
