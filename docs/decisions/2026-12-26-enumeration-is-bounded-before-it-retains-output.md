# STATIC-12. Enumeration is bounded before it retains output

The worker process that lists mutants takes the row limit. It returns that many rows with the true count. A limit of 0 only counts. `--all` refuses, with an error, when the full response cannot fit. The caps are 16 MiB a file, and 64 MiB each of retained source, encoded request and response, checked at each row.

Why: One expression with 139 mutants overflowed standard output on a request that only counted.

Decided: builder (ratified)

Serves: [promise 18, 19](../promises.md), through the `tests` lens.
