# Verdicts on the 69 findings, for issue 969

Not for `main`. `verdicts.json` holds one verdict for each finding in `findings.json`, in its order. I judged them on 28 December 2026 without opening issue 969 or 957, the reviews on the seven pull requests, their shared records, or the script beside the findings.

| | Findings | Distinct problems |
| --- | --- | --- |
| Real, serious | 10 | 7 |
| Real, minor | 53 | 42 |
| Arguable | 6 | 6 |
| Noise | 0 | 0 |

## How I judged

- **A breach of a written rule is real, however slight,** as the instructions say. So every TSDoc comment on an internal is real and minor. They are 36 of the 69 findings and 27 of the 55 distinct problems. Whether they are worth raising one by one is another question, which this count does not answer.
- **Each place is its own problem,** unless one edit answers both. So nine TSDoc findings in one file are nine.
- **A document is serious** when it states a rule or behaviour that the code or a decision contradicts, and someone would act on it.

## The ones I was unsure of

- `F-a826d909`: serious for the rule on keys, though nothing goes wrong until Docker runs prepare commands. It could be minor.
- `F-f6399cb2` and `F-ca11d23d`: serious by the definition. The harm is small, and either could be minor.
- `F-bcc135a8`: minor. By the same definition it could be serious, since it gives two wrong version numbers.
- `F-78601537`: serious. The bullet three above it hints at the new behaviour, so it could be minor.
- `F-31e90158`: real. If the export was dropped on purpose, it is noise. Nothing in the change says so.
- `F-68298611`: exporting the type again would answer part of it and all of `F-31e90158`. I kept them apart, since it names two more types.
- `F-727fd2f0`, `F-89894ec0`, `F-e957be36`, `F-eba50ff1`: real by "Behaviour belongs to the object it is about". The rule's own list of first parameters fits none of them, so someone could call them arguable.
- `F-c3f6332e`: arguable. AGENTS.md says both to update the plan with the work and to let it catch up after a few landings.
- `F-0d224fee`, `F-20a7d3c7`, `F-865da0b9`: real and minor. They could count as an untested guarantee, and so as serious, but only an error of `undefined` slips through.
- `F-078284d9` and `F-e8d4b74b`: arguable. A strict reader of the rule would call both real.

## How blind it was

The file gives no source, but many problems appear twice in different words, so it is plain that each version raised one of each pair. I did not try to work out which version is which, and no verdict rests on a guess. I took the code of pull request 929 into work of my own in December, and had read no review of it.
