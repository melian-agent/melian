# Issue #828: a read is told to its variant by the file it is judged at

The Actions round on [pull request #837](https://github.com/melian-agent/melian/pull/837) at 9d15ffcc2 raised finding 3717da0327f58d80. No test checked which file a read is told to its lens variant at. The maintainer read it as a test gap on 2026-12-16, and #837 merged without the test, so its head did not move.

This adds the test. Rows K12 and K13 of #837's key table, in [comment 7756330931](https://github.com/melian-agent/melian/pull/837#issuecomment-7756330931), swap the file each caller passes to `speaksFor` for the first file the record was shown. K12, for reads, fails only the new test. K13, for sightings, fails an existing one. Each test, run alone, collected one test, passed on the unmutated code, and failed with its swap. No source changed.
