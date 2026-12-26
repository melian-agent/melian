# PROCESS-7. Decision files are read through one parsed tree

`MarkdownDocument` parses a decision or design file once, with the Markdown parser mdast. Links, headings and code all come from that tree. A declaration is a line that starts with `Supersedes:` or `Amends:`, in a paragraph at the top level. Any Markdown file under `docs/decisions/` counts.

Why: A hand-written grammar took eleven rounds of patches. A file name that held a newline kept a replaced policy active.

Decided: not recorded

Serves: [promise 1, 21](../promises.md).
