# STORAGE-13. Caches verify themselves; coverage evidence is immutable

The key of a stored Enola graph hashes the tree, Enola's version, the digest of the program and the hash of the base's policy, separated by NUL. Every read checks the parts of the key, the receipt and the hashes of the files. An entry that cannot be read is a miss. Everything is published by renaming a complete temporary file.

Which tests cover a line is recorded as unavailable. Working it out would run the head's tests, and Melian does not.

Why: A repeat review overwrote a file that a record still named. A process ended by SIGKILL never cleans up.

Decided: not recorded; restore file from step 26's audit.

Serves: [promise 7, 13](../promises.md).
