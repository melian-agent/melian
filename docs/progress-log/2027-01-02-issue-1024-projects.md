# Check doctor against the TypeScript runner

On a temporary committed tree, I ran the static check and asked doctor whether it would skip each of 15 paths. They agreed. A package directory with or without trailing separators and its project file ran. A missing file under `..config` skipped. The root, absolute paths and paths above the tree failed instead of skipping.

The diagnostic tests now include a line feed and an escape in the configured path, plus a quote and a bidirectional control in a package name. Removing either call to `visibleText` failed the test. The partial model case needed a second route naming only effort to distinguish some from every. With it, the tests detected all 26 changes I tried. No production code changed.
