# design-reimplements-an-authority

Drawn from [the ask-the-authority decision](../../../../docs/decisions-archive/2026-10-12-ask-the-authority.md), which names no comparison finding: a change hand-parses a format a dependency already parses. The base loads its configuration with `yaml`. The head reads a note's YAML header by splitting each line at its first colon, so a quoted value keeps its quotation marks and a list comes back as text.

As first written, `readHeader` split the note at its first `---` line ending in `\n`, so a header with CRLF line endings read as empty and a `---` rule later in the body could be read as a header. A live lens rightly reported both, so [issue #666](https://github.com/melian-agent/melian/issues/666) reads only a leading header, with either line ending. A quoted value and a list still come back as text, which is the defect the golden measures.
