# STATIC-5. A raw review harness must supply its check records

A harness is the object a program opens to run a review. Melian's own, `ReviewHarness`, runs the static checks by itself. A caller may pass a raw Pi harness to `reviewChangeset` instead. If it passes no `checks`, Melian throws `ReviewError` `notInstalled` before any task starts.

Why: A caller passed a raw harness and silently skipped every static check.

Decided: not recorded

Serves: [promise 13, 19](../promises.md).
