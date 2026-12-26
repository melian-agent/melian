# LENS-12. Standards are bounded by rendered size, and an omission ends the lens

A lens's standards are bounded at 1 MiB and 1,024 sections as rendered. The count includes headings and trimmed content, with 128 bytes a section and 1,024 bytes for the lead-in reserved.

Past that, whole sections drop, never part of one. Those that are no changed file's nearest go first, deepest folder first, so the root's go last of these. Nearest ones go only if that is not enough.

A carrier is a file that holds or imports standards, such as AGENTS.md. A nested carrier or import over 256 KiB is an omission for each file whose standards come through it. An oversized root carrier is an error, and only when a lens asks for standards that come through it.

Any omission records the lens as `ended` and the review as not reviewed. The note lists up to ten paths in 4 KiB, and counts the rest.

Why: Six 256 KiB files each fitted but their union did not.

Decided: not recorded

State: built (a 7/8 size check in `scripts/check-standards-size.test.mjs` guards Melian's own files)

Serves: [promise 1, 13](../promises.md).
