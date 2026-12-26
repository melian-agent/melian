# LENS-17. Caller context is advisory and bounded

Caller context is a list of places that call the changed code. It comes from a verified, cached graph after the static checks. Any failure leaves the lens running with a note. It never makes a failed static check clean. The places are quoted under the review's nonce, and a lens confirms one with `read_file` before it cites it.

Why: Advisory input must never weaken a closed check.

Serves: [promise 18, 19](../promises.md).
