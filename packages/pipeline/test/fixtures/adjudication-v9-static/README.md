# Main's version 9 adjudication input, with a static check counted

Recorded from production code at `303d97611`, where `melian.adjudication` is version 9 and its input names the review's check `run`. `capture.test.ts.txt`, copied into that checkout's `packages/pipeline/test/`, ran one `static.tsc` check over a type error and reviewed it, and wrote `recorded.json`: the adjudication task's input and initial checkpoint, read through `Harness.getTask`, and the verdict it decided, `findings`.

A version 9 input holds nothing a round with a basis counted, and its `code` is that build's, so `adjudication-static-reopen.test.ts` proves the current definition fails it rather than decide, and that the next review decides again.
