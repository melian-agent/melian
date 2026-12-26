# LENS-14. Enclosing functions come from the compiler, with named bounds

A hunk is one block of changed lines in a diff. At a level that reads `functions`, the prompt carries the whole TypeScript function around each hunk, from the head. TypeScript 7's syntax tree finds it, through `HeadProgram`, from the text in git. It sits inside the nonce boundary.

These are left to `read_file`, and the prompt names them: other languages, a function over 250 lines, a file over 512 KiB, anything past 200 TypeScript files, and blocks past 64 KiB. "The lens is never told a function is carried when it is not."

When a changed line is where one function ends or begins, Melian carries the innermost function, and every function whose opening or closing line is that line and whose span holds it. An edit inside a function carries the innermost alone.

Why: Lenses spent calls reading functions that Melian could supply exactly.

Decided: not recorded; that the blocks join the request key is the maintainer's ruling of 2026-11-14 ([STORAGE-6](2026-12-26-a-lens-runs-key-is-what-ran-and-caller-context-stays-out.md))

Serves: [promise 18, 19](../promises.md).
