# STATIC-13. Mutation selection sets aside what the authorities disagree on

`melian mutants list` and `static.mutation` select only files in the head whose `Revision.newKind` is `file` or `executable`. Any other kind, such as a symlink, is left unmutated with its kind in the reason. Its target is never read.

Before making mutants, enumeration also sets aside any whole file whose text holds a lone CR, U+2028 or U+2029 anywhere. The reason is `mutationUnmutated.lineBreaks`.

Why: Git stores a symlink's target as its content, so the enumerator parsed path text while Stryker followed the link. The parser counts line breaks that git does not, so the wrong expression was mutated.

Decided: builder (ratified)

State: built (the line-break rule for `static.mutation` is not built)

Serves: [promise 18, 19](../promises.md), through the `tests` lens.
