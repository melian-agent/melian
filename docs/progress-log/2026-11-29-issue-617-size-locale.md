# Issue 617, pull request B: the size guard reads under the C locale

Builder agent: round 5 on [pull request #645](https://github.com/melian-agent/melian/pull/645), at `941ab073d`, raised the acknowledge finding `91c211381926919a`. The size step's guard matched its output against `[{}\":,A-Za-z0-9]`. Bash resolves a bracket range by the locale's collation, so under `en_US.UTF-8` the range `A-Za-z` matches `é` and `ａ`, and `${#counts}` counts characters, not bytes. The guard then passed text it exists to refuse. GitHub's runners default to `C.UTF-8`, where it held, so the gap needed a runner with a collating locale, or a changed producer.

The step now starts with `export LC_ALL=C`, so the class is ASCII and the bound counts bytes on any runner.

Failing test first, at `941ab073d`, with an `en_US.UTF-8` locale built by `localedef` and named through `LOCPATH`, since this container had none. The step exited 0 and wrote `{"note":"é"}` as its output, where the test expected a refusal. A second assertion, that the script's first line is `export LC_ALL=C`, also failed. It holds the fix on a runner whose locale does not collate, where the behavioural case passes either way. Both pass after the fix, with and without `LOCPATH`.

Mutants: the guard is shell, which the enumerator does not list. Dropping `export LC_ALL=C` fails both assertions, as the failing run above shows.

The same round raised `0c6ac946db441ec3`, a policy notice on the AGENTS.md change in `941ab073d`, which needs a maintainer's read.
